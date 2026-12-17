import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import type {
    PlayerClubRepresentation,
    PlayerStatistics,
    PlayerStatisticsScope,
} from '../../../football/statistics/player-statistics.dto.js';
import {
    InvalidPlayerStatisticsQueryError,
    PlayerStatisticsService,
} from '../../../football/statistics/player-statistics.service.js';
import { AgentToolError } from '../../types/agent-tool-error.js';
import type {
    AgentTool,
    AgentToolOutput,
} from '../../types/agent-tool.type.js';
import { PrivateToolEvidence } from '../../types/private-tool-evidence.js';
import {
    compactPlayerMetrics,
    OBSERVED_CLUB_EXPLANATION,
    PLAYER_METRIC_GLOSSARY,
    RESULT_FORMAT_NOTE,
    type CompactPlayerMetrics,
} from './football-tool-format.js';
import {
    idSchema,
    quoteId,
    readIdArguments,
    SEASON_DESCRIPTION,
} from './football-tool-input.js';
import { FOOTBALL_TOOL_NAMES } from './football-tool-names.js';

export interface PlayerStatisticsToolResult extends CompactPlayerMetrics {
    player: { playerId: string; name: string };
    scope: PlayerStatisticsScope;
    /** Clubs the player appeared for in scope, earliest first. Observed only. */
    clubsInScope: Omit<PlayerClubRepresentation, 'imageUrl'>[];
    limitations: { code: string; message: string }[];
    format: string;
}

@Injectable()
export class PlayerStatisticsTool implements AgentTool {
    constructor(
        private readonly statisticsService: PlayerStatisticsService,
    ) {}

    readonly definition: Anthropic.Tool = {
        name: FOOTBALL_TOOL_NAMES.playerStatistics,
        description:
            'Aggregated match statistics for ONE known football player over a ' +
            'season, from locally ingested matches only: appearances, starts, ' +
            'minutes, and totals, per-90 values and averages of every catalogued ' +
            'metric, each with its data coverage. This is the DETAILED evidence ' +
            'tool: the search and squad tools return compact summaries only, ' +
            'so call it for each shortlisted candidate or squad member whose ' +
            'evidence you need (metrics beyond the summary, totals as well as ' +
            'per-90s, coverage, clubs) before drawing conclusions about them. ' +
            `Use ${FOOTBALL_TOOL_NAMES.transferCandidateSearch} to find or ` +
            'compare players, rather than calling this for many players. ' +
            'Optional leagueId restricts to one league; optional clubId ' +
            'to matches in which the player represented that club. ' +
            `${OBSERVED_CLUB_EXPLANATION} ${PLAYER_METRIC_GLOSSARY} ` +
            'Holds no age, contract, value, injury or availability data. ' +
            'Fails with not_found for an unknown playerId.',
        input_schema: {
            type: 'object',
            properties: {
                playerId: idSchema(
                    'Player identifier from the ingested data, e.g. from a squad or candidate result.',
                ),
                season: idSchema(SEASON_DESCRIPTION),
                leagueId: idSchema(
                    'Optional league identifier; omit for every ingested league in the season.',
                ),
                clubId: idSchema(
                    'Optional club identifier; only matches in which the player represented this club.',
                ),
            },
            required: ['playerId', 'season'],
            additionalProperties: false,
        },
    };

    async execute(input: unknown): Promise<PlayerStatisticsToolResult> {
        return (await this.executeWithEvidence(input)).result;
    }

    async executeWithEvidence(
        input: unknown,
    ): Promise<AgentToolOutput<PlayerStatisticsToolResult, PlayerStatistics>> {
        const args = readIdArguments(
            input,
            ['playerId', 'season'],
            ['leagueId', 'clubId'],
        );

        let statistics: PlayerStatistics | null;

        try {
            statistics =
                await this.statisticsService.getPlayerStatistics(args);
        } catch (error) {
            if (error instanceof InvalidPlayerStatisticsQueryError) {
                throw new AgentToolError('invalid_input', error.reason);
            }

            throw error;
        }

        if (!statistics) {
            throw new AgentToolError(
                'not_found',
                `No player with playerId ${quoteId(args.playerId)} exists in the ingested data`,
            );
        }

        return {
            result: formatPlayerStatistics(statistics),
            evidence: new PrivateToolEvidence(statistics),
        };
    }
}

export function formatPlayerStatistics(
    statistics: PlayerStatistics,
): PlayerStatisticsToolResult {
    const limitations = [
        {
            code: 'observed_not_registration',
            message: OBSERVED_CLUB_EXPLANATION,
        },
    ];

    if (statistics.appearances.matches === 0) {
        limitations.push({
            code: 'no_appearances_in_scope',
            message:
                'The player has no appearance in ingested matches within this scope; every metric is null. This says nothing about matches that were not ingested.',
        });
    }

    return {
        player: {
            playerId: statistics.playerId,
            name: statistics.name,
        },
        scope: statistics.scope,
        clubsInScope: statistics.clubs.map(
            ({ imageUrl: _imageUrl, ...club }) => club,
        ),
        ...compactPlayerMetrics(statistics),
        limitations,
        format: RESULT_FORMAT_NOTE,
    };
}
