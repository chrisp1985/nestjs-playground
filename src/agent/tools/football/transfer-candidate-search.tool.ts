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
    MOST_RECENT_CLUB_BASIS,
    TransferCandidateService,
} from '../../../football/recruitment/transfer-candidate.service.js';
import {
    DEFAULT_SORT,
    SEARCH_LIMITS,
    SORT_TIE_BREAKERS,
} from '../../../football/recruitment/transfer-candidate.validation.js';
import type { MinutesTotal } from '../../../football/statistics/player-statistics.dto.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import type { AgentTool } from '../../types/agent-tool.type.js';
import {
    compactPlayerMetrics,
    compactPlayerPositions,
    isoDate,
    OBSERVED_CLUB_EXPLANATION,
    OBSERVED_POSITION_EXPLANATION,
    PLAYER_METRIC_GLOSSARY,
    RESULT_FORMAT_NOTE,
    round,
    type CompactPlayerMetrics,
    type CompactPlayerPositions,
} from './football-tool-format.js';
import { idSchema, SEASON_DESCRIPTION } from './football-tool-input.js';
import { FOOTBALL_TOOL_NAMES } from './football-tool-names.js';

/** Metrics that carry coverage, i.e. every metric but appearance metrics. */
const COVERAGE_METRIC_IDS = CANDIDATE_METRIC_IDS.filter(
    (id) => CANDIDATE_METRICS.get(id)?.coverage !== null,
);

const APPEARANCE_METRIC_IDS = CANDIDATE_METRIC_IDS.filter(
    (id) => CANDIDATE_METRICS.get(id)?.kind === 'appearance',
);

export interface CompactCandidate extends CompactPlayerMetrics {
    rank: number;
    playerId: string;
    name: string;
    /** The value of criteria.sort.metric; null sorts last. */
    sortValue: number | null;
    mostRecentObservedClub: {
        status: MostRecentObservedClub['status'];
        /** Null when ambiguous. */
        club: { clubId: string; name: string } | null;
        clubs: { clubId: string; name: string }[];
        lastAppearanceDate: string;
        evidenceMatchIds: string[];
    };
    mostRecentAppearanceInScope: {
        matchId: string;
        date: string;
        clubId: string;
        leagueId: string;
    };
    clubsInScope: {
        clubId: string;
        name: string;
        appearances: number;
        starts: number;
        minutesPlayed: MinutesTotal;
    }[];
    leaguesInScope: {
        leagueId: string;
        appearances: number;
        starts: number;
        minutesPlayed: MinutesTotal;
    }[];
    positions: CompactPlayerPositions & {
        matchedRequestedPositions: {
            position: string;
            starts: number;
            shareOfStartsPct: number | null;
            isPrimary: boolean;
        }[];
    };
}

export interface TransferCandidateSearchToolResult {
    criteria: TransferCandidateCriteria;
    totalEligibleCandidates: number;
    returnedCandidates: number;
    /** True when more candidates met every criterion than were returned. */
    moreCandidatesAvailable: boolean;
    exclusion: CandidateExclusionSummary | null;
    candidates: CompactCandidate[];
    dataCoverage: Omit<
        TransferCandidateSearchResult['dataCoverage'],
        'earliestKickoffAt' | 'latestKickoffAt'
    > & { earliestDate: string | null; latestDate: string | null };
    dataNature: TransferCandidateSearchResult['dataNature'];
    mostRecentObservedClubBasis: string;
    positionMappingStatus: 'provisional';
    limitations: SearchLimitation[];
    format: string;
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
            'metric. Use it to FIND and COMPARE players; use ' +
            `${FOOTBALL_TOOL_NAMES.playerStatistics} to examine one player. ` +
            'It filters and orders only: no suitability score, judgement or ' +
            'recommendation is made, and no age, contract, value, wage, ' +
            'nationality, injury or availability data exists. Metric ids: ' +
            `${APPEARANCE_METRIC_IDS.join(', ')} (appearance counts and ` +
            'standard-feed minutes; no coverage); "<metric>.total" and ' +
            '"<metric>.per90" for additive metrics; "averageRating" and ' +
            '"passAccuracy" (0-100) as averages. coverageRequirements ' +
            'minMinutes applies only to per90 metrics, and counts the ' +
            'per-90-eligible minutes in that metric\'s own basis. Missing ' +
            'values never satisfy a filter and always sort last. Ties break ' +
            `by ${SORT_TIE_BREAKERS.join(', then ')}. ` +
            `${OBSERVED_CLUB_EXPLANATION} ${OBSERVED_POSITION_EXPLANATION} ` +
            'A position filter matches any observed starting slot (primary ' +
            'or secondary), so bench-only players never match one. ' +
            `${PLAYER_METRIC_GLOSSARY} Results are capped by limit ` +
            `(default ${SEARCH_LIMITS.defaultLimit}, max ` +
            `${SEARCH_LIMITS.maxLimit}); totalEligibleCandidates and ` +
            'moreCandidatesAvailable say whether more matched. Each ' +
            'candidate is about 2 KB, so prefer specific criteria and a ' +
            'modest limit. An empty result is not an error: check ' +
            'limitations and dataCoverage.',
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
                limit: {
                    type: 'integer',
                    minimum: 1,
                    maximum: SEARCH_LIMITS.maxLimit,
                    description: `Candidates to return; default ${SEARCH_LIMITS.defaultLimit}.`,
                },
            },
            required: ['season', 'minMinutes'],
            additionalProperties: false,
        },
    };

    async execute(
        input: unknown,
    ): Promise<TransferCandidateSearchToolResult> {
        let result: TransferCandidateSearchResult;

        try {
            // The service validates the untrusted request completely at
            // runtime (types, bounds, catalogued metrics, unknown fields)
            // before any database work.
            result = await this.candidateService.searchCandidates(
                input as TransferCandidateSearchRequest,
            );
        } catch (error) {
            if (error instanceof InvalidTransferCandidateSearchError) {
                throw new AgentToolError(
                    'invalid_input',
                    error.issues.join('; '),
                );
            }

            throw error;
        }

        return formatTransferCandidateSearch(result);
    }
}

export function formatTransferCandidateSearch(
    result: TransferCandidateSearchResult,
): TransferCandidateSearchToolResult {
    const {
        earliestKickoffAt,
        latestKickoffAt,
        ...dataCoverage
    } = result.dataCoverage;

    return {
        criteria: result.criteria,
        totalEligibleCandidates: result.totalEligibleCandidates,
        returnedCandidates: result.returnedCandidates,
        moreCandidatesAvailable:
            result.totalEligibleCandidates > result.returnedCandidates,
        exclusion: result.exclusion,
        candidates: result.candidates.map(compactCandidate),
        dataCoverage: {
            ...dataCoverage,
            earliestDate: isoDate(earliestKickoffAt),
            latestDate: isoDate(latestKickoffAt),
        },
        dataNature: result.dataNature,
        mostRecentObservedClubBasis: MOST_RECENT_CLUB_BASIS,
        positionMappingStatus: result.positionMapping.status,
        limitations: result.limitations,
        format: RESULT_FORMAT_NOTE,
    };
}

function compactCandidate(candidate: TransferCandidate): CompactCandidate {
    const recent = candidate.mostRecentObservedClub;
    const inScope = candidate.mostRecentAppearanceInScope;
    const club = (value: { clubId: string; name: string }) => ({
        clubId: value.clubId,
        name: value.name,
    });

    return {
        rank: candidate.rank,
        playerId: candidate.playerId,
        name: candidate.name,
        sortValue: round(candidate.sortValue.value),
        mostRecentObservedClub: {
            status: recent.status,
            club: recent.club ? club(recent.club) : null,
            clubs: recent.clubs.map(club),
            lastAppearanceDate: isoDate(recent.lastAppearanceAt)!,
            evidenceMatchIds: recent.evidence.map((item) => item.matchId),
        },
        mostRecentAppearanceInScope: {
            matchId: inScope.matchId,
            date: isoDate(inScope.kickoffAt)!,
            clubId: inScope.clubId,
            leagueId: inScope.leagueId,
        },
        clubsInScope: candidate.clubsInScope.map((item) => ({
            clubId: item.clubId,
            name: item.name,
            appearances: item.appearances,
            starts: item.starts,
            minutesPlayed: item.minutesPlayed,
        })),
        leaguesInScope: candidate.leaguesInScope.map((item) => ({
            leagueId: item.leagueId,
            appearances: item.appearances,
            starts: item.starts,
            minutesPlayed: item.minutesPlayed,
        })),
        positions: {
            ...compactPlayerPositions(candidate.positions),
            matchedRequestedPositions:
                candidate.positions.matchedRequestedPositions.map((match) => ({
                    position: match.position,
                    starts: match.starts,
                    shareOfStartsPct: match.shareOfStarts.percentage,
                    isPrimary: match.isPrimary,
                })),
        },
        ...compactPlayerMetrics(candidate),
    };
}
