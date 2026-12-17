import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { OBSERVED_POSITIONS } from '../../../football/squad/position-mapping.js';
import {
    CANDIDATE_METRICS,
    CANDIDATE_METRIC_IDS,
} from '../../../football/recruitment/candidate-metrics.js';
import {
    METRIC_FILTER_OPERATORS,
    SORT_DIRECTIONS,
    type CandidateExclusionSummary,
    type MostRecentObservedClub,
    type SearchLimitation,
    type TransferCandidate,
    type TransferCandidateCriteria,
    type TransferCandidateSearchRequest,
    type TransferCandidateSearchResult,
} from '../../../football/recruitment/transfer-candidate.dto.js';
import {
    InvalidTransferCandidateSearchError,
    STANDING_LIMITATIONS,
    TransferCandidateService,
} from '../../../football/recruitment/transfer-candidate.service.js';
import {
    DEFAULT_SORT,
    SEARCH_LIMITS,
    SORT_TIE_BREAKERS,
    validateTransferCandidateSearch,
} from '../../../football/recruitment/transfer-candidate.validation.js';
import type { ObservedPosition } from '../../../football/squad/position-mapping.js';
import type {
    AdditiveStatistic,
    AverageStatistic,
    WeightedAverageStatistic,
} from '../../../football/statistics/player-statistics.dto.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import type {
    AgentTool,
    AgentToolOutput,
} from '../../types/agent-tool.type.js';
import { PrivateToolEvidence } from '../../types/private-tool-evidence.js';
import {
    compactAppearances,
    isoDate,
    OBSERVED_CLUB_EXPLANATION,
    OBSERVED_POSITION_EXPLANATION,
    PLAYER_METRIC_UNITS_NOTE,
    round,
    splitLimitations,
    STANDING_LIMITATIONS_NOTE,
    type CompactAppearances,
} from './football-tool-format.js';
import { idSchema, SEASON_DESCRIPTION } from './football-tool-input.js';
import { FOOTBALL_TOOL_NAMES } from './football-tool-names.js';

/*
 * The agent-facing projection of the transfer candidate search. The REST
 * search returns every metric of every candidate with its coverage (about
 * 2 KB a candidate); the agent gets a compact summary per candidate with only
 * the metrics relevant to the requested profile, and retrieves a player's
 * full evidence with get_player_statistics when it needs it.
 */

/**
 * Candidate limits for the agent tool, tighter than the REST search's
 * (SEARCH_LIMITS): the agent shortlists, then retrieves detail per player.
 */
export const AGENT_SEARCH_LIMITS = {
    defaultLimit: 10,
    maxLimit: 20,
    maxIncludeMetrics: 10,
} as const;

/**
 * Summary metrics when the request names no performance metric (in sort,
 * metricFilters, coverageRequirements or includeMetrics).
 */
export const DEFAULT_SUMMARY_METRICS = [
    'goals.per90',
    'assists.per90',
    'expectedGoals.per90',
    'expectedAssists.per90',
    'averageRating',
] as const;

/** Metrics that carry coverage, i.e. every metric but appearance metrics. */
const COVERAGE_METRIC_IDS = CANDIDATE_METRIC_IDS.filter(
    (id) => CANDIDATE_METRICS.get(id)?.coverage !== null,
);

const APPEARANCE_METRIC_IDS = CANDIDATE_METRIC_IDS.filter(
    (id) => CANDIDATE_METRICS.get(id)?.kind === 'appearance',
);

/**
 * One summary metric of a candidate, with the evidence behind it:
 * - matches: reporting appearances, or for per90 the per-90-eligible ones;
 * - minutes: per90 only, the minutes (in the metric's basis) it is over;
 * - weightTotal: weighted averages only, e.g. pass attempts.
 * value is null when nothing was reported; never zero in its place.
 */
export type SummaryMetric =
    | { value: number | null; matches: number }
    | { value: number | null; matches: number; minutes: number }
    | { value: number | null; matches: number; weightTotal: number | null };

export interface CandidateSummary {
    rank: number;
    playerId: string;
    name: string;
    mostRecentObservedClub: {
        status: MostRecentObservedClub['status'];
        /** One club unless ambiguous. */
        clubs: { clubId: string; name: string }[];
        lastAppearanceDate: string;
    };
    /** Other clubs the player appeared for in scope (e.g. before a move). */
    otherClubsInScope: { clubId: string; name: string; appearances: number }[];
    leagueIdsInScope: string[];
    lastAppearanceInScopeDate: string;
    positions: {
        lineupStarts: number;
        primary: ObservedPosition | null;
        primaryTied: boolean;
        /** Starts per observed starting position, most frequent first. */
        startsByPosition: Partial<Record<ObservedPosition, number>>;
        unknownStarts: number;
    };
    appearances: CompactAppearances;
    /** Keyed by candidate metric id; see summaryMetrics. */
    metrics: Record<string, SummaryMetric>;
}

export interface TransferCandidateSearchToolResult {
    criteria: Omit<TransferCandidateCriteria, 'sort'> & {
        sort: Omit<TransferCandidateCriteria['sort'], 'nulls' | 'tieBreakers'>;
    };
    totalEligibleCandidates: number;
    returnedCandidates: number;
    /** True when more candidates met every criterion than were returned. */
    moreCandidatesAvailable: boolean;
    exclusion: CandidateExclusionSummary | null;
    /** The metric ids in every candidate's `metrics`, in this order. */
    summaryMetrics: string[];
    candidates: CandidateSummary[];
    dataCoverage: Omit<
        TransferCandidateSearchResult['dataCoverage'],
        'earliestKickoffAt' | 'latestKickoffAt'
    > & { earliestDate: string | null; latestDate: string | null };
    limitations: SearchLimitation[];
    standingLimitations: string[];
}

const metricIdSchema = (ids: readonly string[], description: string) =>
    ({ type: 'string', enum: [...ids], description }) as const;

@Injectable()
export class TransferCandidateSearchTool implements AgentTool {
    constructor(
        private readonly candidateService: TransferCandidateService,
    ) {}

    readonly definition: Anthropic.Tool = {
        name: FOOTBALL_TOOL_NAMES.transferCandidateSearch,
        description:
            'Deterministic search for transfer candidates among players with ' +
            'appearances in locally ingested matches: filters by season, ' +
            'leagues, observed starting positions, minimum minutes, metric ' +
            'thresholds and minimum data coverage, excludes players whose ' +
            'most recent observed club is a given club, then sorts by one ' +
            'metric. Use it to FIND, SHORTLIST and COMPARE players. It ' +
            'returns compact summaries: identity, most recent observed club, ' +
            'observed positions, appearances and minutes, and only the ' +
            'summary metrics (listed in summaryMetrics) with their coverage. ' +
            'Summary metrics are the sort metric, metricFilters, ' +
            'coverageRequirements and includeMetrics; with none of those, ' +
            `${DEFAULT_SUMMARY_METRICS.join(', ')}. Use includeMetrics for ` +
            'further metrics of the recruitment profile, and ' +
            `${FOOTBALL_TOOL_NAMES.playerStatistics} for the full evidence ` +
            '(every metric, totals and per-90s, clubs) of a shortlisted ' +
            'player before drawing conclusions about them. In each summary ' +
            'metric, matches is the appearances it rests on (per-90: the ' +
            'per-90-eligible ones) and minutes the per-90 denominator. ' +
            'It filters and orders only: no suitability score, judgement or ' +
            'recommendation is made, and no age, contract, value, wage, ' +
            'nationality, injury or availability data exists. Metric ids: ' +
            `${APPEARANCE_METRIC_IDS.join(', ')} (appearance counts and ` +
            'standard-feed minutes; no coverage); "<metric>.total" and ' +
            '"<metric>.per90" for additive metrics; "averageRating" and ' +
            '"passAccuracy" (0-100) as averages. coverageRequirements ' +
            'minMinutes applies only to per90 metrics, and counts the ' +
            'per-90-eligible minutes in that metric\'s own basis. Missing ' +
            'values (null, never zero) never satisfy a filter and always ' +
            `sort last. Ties break by ${SORT_TIE_BREAKERS.join(', then ')}. ` +
            `${OBSERVED_CLUB_EXPLANATION} ${OBSERVED_POSITION_EXPLANATION} ` +
            'A position filter matches any observed starting slot (primary ' +
            'or secondary), so bench-only players never match one. ' +
            `${PLAYER_METRIC_UNITS_NOTE} Per-90 values use only ` +
            'appearances that reported the metric with positive minutes in ' +
            'its basis. Results are capped by limit ' +
            `(default ${AGENT_SEARCH_LIMITS.defaultLimit}, max ` +
            `${AGENT_SEARCH_LIMITS.maxLimit}); totalEligibleCandidates and ` +
            'moreCandidatesAvailable say whether more matched: narrow the ' +
            'criteria rather than raise the limit. An empty result is not an ' +
            `error: check limitations and dataCoverage. ${STANDING_LIMITATIONS_NOTE} ` +
            'Derived decimals are rounded to 3 places; dates are UTC kick-off dates.',
        input_schema: {
            type: 'object',
            properties: {
                season: idSchema(SEASON_DESCRIPTION),
                leagueIds: {
                    type: 'array',
                    items: idSchema('League identifier.'),
                    minItems: 1,
                    maxItems: SEARCH_LIMITS.maxLeagueIds,
                    description:
                        'Recruitment leagues; omit to search every ingested league in the season.',
                },
                positions: {
                    type: 'array',
                    items: { type: 'string', enum: [...OBSERVED_POSITIONS] },
                    minItems: 1,
                    maxItems: OBSERVED_POSITIONS.length,
                    description:
                        'Observed starting positions (formation slots, not natural positions); a player matches if they started in any of them. Omit for every position.',
                },
                excludeClubId: idSchema(
                    'Exclude players whose most recent observed club is this club, e.g. the recruiting club.',
                ),
                minMinutes: {
                    type: 'integer',
                    minimum: 0,
                    maximum: SEARCH_LIMITS.maxMinutes,
                    description:
                        'Minimum standard-feed minutes in scope; players without reported minutes count as 0.',
                },
                metricFilters: {
                    type: 'array',
                    maxItems: SEARCH_LIMITS.maxMetricFilters,
                    description:
                        'Numeric thresholds, all of which must hold.',
                    items: {
                        type: 'object',
                        properties: {
                            metric: metricIdSchema(
                                CANDIDATE_METRIC_IDS,
                                'Metric id.',
                            ),
                            operator: {
                                type: 'string',
                                enum: [...METRIC_FILTER_OPERATORS],
                            },
                            value: {
                                type: 'number',
                                minimum: -SEARCH_LIMITS.maxAbsoluteFilterValue,
                                maximum: SEARCH_LIMITS.maxAbsoluteFilterValue,
                                description:
                                    'In the metric\'s own unit, e.g. per-90 rate, total, percentage (0-100) or minutes.',
                            },
                        },
                        required: ['metric', 'operator', 'value'],
                        additionalProperties: false,
                    },
                },
                coverageRequirements: {
                    type: 'array',
                    maxItems: SEARCH_LIMITS.maxCoverageRequirements,
                    description:
                        'Minimum evidence behind a metric; set minMatches, minMinutes (per90 metrics only) or both.',
                    items: {
                        type: 'object',
                        properties: {
                            metric: metricIdSchema(
                                COVERAGE_METRIC_IDS,
                                'Metric id (not an appearance metric).',
                            ),
                            minMatches: {
                                type: 'integer',
                                minimum: 0,
                                maximum: SEARCH_LIMITS.maxCoverageMatches,
                            },
                            minMinutes: {
                                type: 'integer',
                                minimum: 0,
                                maximum: SEARCH_LIMITS.maxMinutes,
                            },
                        },
                        required: ['metric'],
                        additionalProperties: false,
                    },
                },
                sort: {
                    type: 'object',
                    description: `Defaults to ${DEFAULT_SORT.metric} ${DEFAULT_SORT.direction}.`,
                    properties: {
                        metric: metricIdSchema(
                            CANDIDATE_METRIC_IDS,
                            'Metric id to sort by.',
                        ),
                        direction: {
                            type: 'string',
                            enum: [...SORT_DIRECTIONS],
                            description: 'Defaults to desc.',
                        },
                    },
                    required: ['metric'],
                    additionalProperties: false,
                },
                includeMetrics: {
                    type: 'array',
                    items: metricIdSchema(
                        COVERAGE_METRIC_IDS,
                        'Metric id (not an appearance metric).',
                    ),
                    minItems: 1,
                    maxItems: AGENT_SEARCH_LIMITS.maxIncludeMetrics,
                    description:
                        'Further metrics to show in each candidate summary, e.g. those that matter for the recruitment profile; they do not filter or sort.',
                },
                limit: {
                    type: 'integer',
                    minimum: 1,
                    maximum: AGENT_SEARCH_LIMITS.maxLimit,
                    description: `Candidates to return; default ${AGENT_SEARCH_LIMITS.defaultLimit}.`,
                },
            },
            required: ['season', 'minMinutes'],
            additionalProperties: false,
        },
    };

    async execute(
        input: unknown,
    ): Promise<TransferCandidateSearchToolResult> {
        return (await this.executeWithEvidence(input)).result;
    }

    async executeWithEvidence(
        input: unknown,
    ): Promise<
        AgentToolOutput<
            TransferCandidateSearchToolResult,
            TransferCandidateSearchResult
        >
    > {
        const { request, includeMetrics } = readToolArguments(input);
        let result: TransferCandidateSearchResult;

        try {
            // The service validates the untrusted request completely at
            // runtime (types, bounds, catalogued metrics, unknown fields)
            // before any database work.
            result = await this.candidateService.searchCandidates(request);
        } catch (error) {
            if (error instanceof InvalidTransferCandidateSearchError) {
                throw new AgentToolError(
                    'invalid_input',
                    error.issues.join('; '),
                );
            }

            throw error;
        }

        return {
            result: formatTransferCandidateSearch(result, includeMetrics),
            evidence: new PrivateToolEvidence(result),
        };
    }
}

/**
 * Applies the agent's limit and strips the tool-only fields. Issues with
 * either are reported together with every issue the service validation
 * finds, so the LLM sees all of them at once.
 */
function readToolArguments(input: unknown): {
    request: TransferCandidateSearchRequest;
    includeMetrics: string[];
} {
    if (
        typeof input !== 'object' ||
        input === null ||
        Array.isArray(input)
    ) {
        // Left to the service, which rejects it with its own message.
        return {
            request: input as TransferCandidateSearchRequest,
            includeMetrics: [],
        };
    }

    const { includeMetrics: rawInclude, ...rest } = input as Record<
        string,
        unknown
    >;
    const issues: string[] = [];
    const request = { ...rest } as Record<string, unknown>;

    if (request.limit === undefined) {
        request.limit = AGENT_SEARCH_LIMITS.defaultLimit;
    } else if (
        !Number.isInteger(request.limit) ||
        (request.limit as number) < 1 ||
        (request.limit as number) > AGENT_SEARCH_LIMITS.maxLimit
    ) {
        issues.push(
            `limit must be an integer from 1 to ${AGENT_SEARCH_LIMITS.maxLimit}`,
        );
        // Validated by this tool only; the service sees a valid default.
        request.limit = AGENT_SEARCH_LIMITS.defaultLimit;
    }

    const includeMetrics = readIncludeMetrics(rawInclude, issues);

    if (issues.length > 0) {
        try {
            validateTransferCandidateSearch(request);
        } catch (error) {
            if (!(error instanceof InvalidTransferCandidateSearchError)) {
                throw error;
            }

            issues.push(...error.issues);
        }

        throw new AgentToolError('invalid_input', issues.join('; '));
    }

    return {
        request: request as unknown as TransferCandidateSearchRequest,
        includeMetrics,
    };
}

function readIncludeMetrics(value: unknown, issues: string[]): string[] {
    if (value === undefined || value === null) {
        return [];
    }

    if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > AGENT_SEARCH_LIMITS.maxIncludeMetrics
    ) {
        issues.push(
            `includeMetrics must be an array of 1 to ${AGENT_SEARCH_LIMITS.maxIncludeMetrics} metric ids`,
        );
        return [];
    }

    const metrics: string[] = [];

    value.forEach((item, index) => {
        if (typeof item === 'string' && COVERAGE_METRIC_IDS.includes(item)) {
            metrics.push(item);
        } else {
            issues.push(
                `includeMetrics[${index}] must be a supported metric id other than an appearance metric`,
            );
        }
    });

    return metrics;
}

/**
 * The metric ids shown per candidate: those the request is about, in the
 * order sort, filters, coverage requirements, includeMetrics, without
 * duplicates or appearance metrics (always in `appearances`); the defaults
 * when that leaves none.
 */
export function selectSummaryMetrics(
    criteria: TransferCandidateCriteria,
    includeMetrics: readonly string[] = [],
): string[] {
    const requested = [
        criteria.sort.metric,
        ...criteria.metricFilters.map((filter) => filter.metric),
        ...criteria.coverageRequirements.map((item) => item.metric),
        ...includeMetrics,
    ].filter((id) => COVERAGE_METRIC_IDS.includes(id));
    const unique = [...new Set(requested)];

    return unique.length > 0 ? unique : [...DEFAULT_SUMMARY_METRICS];
}

export function formatTransferCandidateSearch(
    result: TransferCandidateSearchResult,
    includeMetrics: readonly string[] = [],
): TransferCandidateSearchToolResult {
    const {
        earliestKickoffAt,
        latestKickoffAt,
        ...dataCoverage
    } = result.dataCoverage;
    const {
        nulls: _nulls,
        tieBreakers: _tieBreakers,
        ...sort
    } = result.criteria.sort;
    const summaryMetrics = selectSummaryMetrics(
        result.criteria,
        includeMetrics,
    );

    return {
        criteria: { ...result.criteria, sort },
        totalEligibleCandidates: result.totalEligibleCandidates,
        returnedCandidates: result.returnedCandidates,
        moreCandidatesAvailable:
            result.totalEligibleCandidates > result.returnedCandidates,
        exclusion: result.exclusion,
        summaryMetrics,
        candidates: result.candidates.map((candidate) =>
            summariseCandidate(candidate, summaryMetrics),
        ),
        dataCoverage: {
            ...dataCoverage,
            earliestDate: isoDate(earliestKickoffAt),
            latestDate: isoDate(latestKickoffAt),
        },
        ...splitLimitations(result.limitations, STANDING_LIMITATIONS),
    };
}

function summariseCandidate(
    candidate: TransferCandidate,
    summaryMetrics: readonly string[],
): CandidateSummary {
    const recent = candidate.mostRecentObservedClub;
    const recentClubIds = new Set(recent.clubs.map((club) => club.clubId));
    const { positions } = candidate;
    const startsByPosition: CandidateSummary['positions']['startsByPosition'] =
        {};

    for (const frequency of [
        ...(positions.primary ? [positions.primary] : []),
        ...positions.secondary,
    ]) {
        // Primary and secondary are mapped positions, never 'unknown'.
        startsByPosition[frequency.position as ObservedPosition] =
            frequency.starts;
    }

    return {
        rank: candidate.rank,
        playerId: candidate.playerId,
        name: candidate.name,
        mostRecentObservedClub: {
            status: recent.status,
            clubs: recent.clubs.map(({ clubId, name }) => ({ clubId, name })),
            lastAppearanceDate: isoDate(recent.lastAppearanceAt)!,
        },
        otherClubsInScope: candidate.clubsInScope
            .filter((club) => !recentClubIds.has(club.clubId))
            .map(({ clubId, name, appearances }) => ({
                clubId,
                name,
                appearances,
            })),
        leagueIdsInScope: candidate.leaguesInScope.map(
            (league) => league.leagueId,
        ),
        lastAppearanceInScopeDate: isoDate(
            candidate.mostRecentAppearanceInScope.kickoffAt,
        )!,
        positions: {
            lineupStarts: positions.lineupStarts,
            primary: (positions.primary?.position ??
                null) as ObservedPosition | null,
            primaryTied: positions.primaryTied,
            startsByPosition,
            unknownStarts: positions.unknown?.starts ?? 0,
        },
        appearances: compactAppearances(candidate.appearances),
        metrics: Object.fromEntries(
            summaryMetrics.map((id) => [id, summaryMetric(candidate, id)]),
        ),
    };
}

/** One catalogued, non-appearance metric of a candidate, with its evidence. */
export function summaryMetric(
    candidate: Pick<TransferCandidate, 'core' | 'advanced'>,
    id: string,
): SummaryMetric {
    const definition = CANDIDATE_METRICS.get(id);

    if (!definition || definition.kind === 'appearance') {
        throw new Error(`"${id}" is not a summary metric`);
    }

    // Catalogue ids are "<key>.total", "<key>.per90" or "<key>".
    const [key] = id.split('.');
    const statistics = {
        ...candidate.core,
        ...candidate.advanced,
    } as Record<
        string,
        AdditiveStatistic | AverageStatistic | WeightedAverageStatistic
    >;
    const statistic = statistics[key];

    switch (definition.kind) {
        case 'total': {
            const additive = statistic as AdditiveStatistic;

            return {
                value: round(additive.total),
                matches: additive.coverage.matchesWithData,
            };
        }
        case 'per90': {
            const additive = statistic as AdditiveStatistic;

            return {
                value: round(additive.per90),
                matches: additive.coverage.matchesWithMinutes,
                minutes: additive.coverage.minutesWithData,
            };
        }
        case 'average': {
            const average = statistic as AverageStatistic;

            return {
                value: round(average.value),
                matches: average.coverage.matchesWithData,
            };
        }
        case 'weighted_average': {
            const weighted = statistic as WeightedAverageStatistic;

            return {
                value: round(weighted.value),
                matches: weighted.coverage.matchesWithData,
                weightTotal: round(weighted.weightTotal),
            };
        }
    }
}
