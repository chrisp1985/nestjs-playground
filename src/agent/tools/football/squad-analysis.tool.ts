import { Injectable } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import {
    OBSERVED_POSITIONS,
    type ObservedPositionOrUnknown,
} from '../../../football/squad/position-mapping.js';
import type {
    FormationCount,
    ObservedSquadStatus,
    PositionAnalysis,
    PositionIdCount,
    SquadAnalysis,
    SquadAnalysisScope,
    SquadDataCoverage,
    SquadLimitation,
} from '../../../football/squad/squad-analysis.dto.js';
import {
    InvalidSquadAnalysisQueryError,
    SquadAnalysisService,
    STANDING_LIMITATIONS,
} from '../../../football/squad/squad-analysis.service.js';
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
    splitLimitations,
    STANDING_LIMITATIONS_NOTE,
    type CompactAppearances,
} from './football-tool-format.js';
import {
    idSchema,
    quoteId,
    readIdArguments,
    SEASON_DESCRIPTION,
} from './football-tool-input.js';
import { FOOTBALL_TOOL_NAMES } from './football-tool-names.js';

/*
 * The agent-facing projection of the squad analysis: who the club has used,
 * where they started and with what evidence. Per-player performance metrics
 * are left to get_player_statistics, and each player's starts by position
 * appear once, in the positional analysis.
 */

export interface SquadPlayerSummary {
    playerId: string;
    name: string;
    status: ObservedSquadStatus;
    matchdaySquads: number;
    matchdaySquadsWithoutAppearance: number;
    lastNamedDate: string;
    lastAppearanceDate: string | null;
    appearances: CompactAppearances;
    /** Most frequent observed starting slot; null without a known one. */
    primaryPosition: ObservedPositionOrUnknown | null;
    primaryTied: boolean;
    /** Share of the club's ingested matches the player started, percent. */
    startedPctOfClubMatches: number | null;
}

export interface CompactPositionAnalysis {
    position: ObservedPositionOrUnknown;
    distinctPlayers: number;
    totalStarts: number;
    matchesWithStarter: number;
    players: {
        playerId: string;
        name: string;
        starts: number;
        shareOfPositionStartsPct: number | null;
        lastStartDate: string;
    }[];
}

export interface SquadAnalysisToolResult {
    club: { clubId: string; name: string };
    scope: SquadAnalysisScope;
    matches: {
        total: number;
        earliestDate: string | null;
        latestDate: string | null;
        leagueIds: string[];
        formations: FormationCount[];
    };
    observedSquad: SquadPlayerSummary[];
    positionalAnalysis: {
        /** Mapped positions with at least one start, in pitch order. */
        observedPositions: CompactPositionAnalysis[];
        /** Mapped positions in which no start was observed. */
        positionsWithoutStarts: ObservedPositionOrUnknown[];
        /** Starts the provisional mapping could not place; null without any. */
        unknown: CompactPositionAnalysis | null;
        unknownEvidence: {
            missingPositionId: number;
            unrecognisedPositionIds: PositionIdCount[];
        };
    };
    coverage: SquadDataCoverage;
    limitations: SquadLimitation[];
    standingLimitations: string[];
}

@Injectable()
export class SquadAnalysisTool implements AgentTool {
    constructor(private readonly squadService: SquadAnalysisService) {}

    readonly definition: Anthropic.Tool = {
        name: FOOTBALL_TOOL_NAMES.squadAnalysis,
        description:
            'Evidence about the squad a club has been OBSERVED using in its ' +
            'locally ingested matches for a season: every player named in a ' +
            'matchday squad (status, matchday squads, appearances, starts, ' +
            'minutes, primary observed starting position), the starts in each ' +
            'position and who made them, positions without any observed ' +
            'start, formations, data coverage and limitations. Use it to ' +
            'understand a club\'s usage and positional distribution of ' +
            'starts before looking for reinforcements. It holds no ' +
            'per-player performance metrics: call ' +
            `${FOOTBALL_TOOL_NAMES.playerStatistics} (with this clubId) for ` +
            'the players whose evidence matters. A player\'s starts by ' +
            'position are in positionalAnalysis (observedPositions[].players). ' +
            'The observed squad is NOT the registered or ' +
            'current squad: players never named in an ingested match are ' +
            'absent, departed players may be present, and absences are not ' +
            'interpreted (no injury, suspension or selection status). Minutes ' +
            'are not attributed to positions. No depth judgement is made. ' +
            `${OBSERVED_CLUB_EXPLANATION} ${OBSERVED_POSITION_EXPLANATION} ` +
            `Mapped positions: ${OBSERVED_POSITIONS.join(', ')}. ` +
            'minutesPlayed.total is null when no appearance reported minutes ' +
            '(never zero in its place). In observedSquad[].appearances, ' +
            'matches, starts and minutesPlayed.total have the player metric ' +
            'ids appearances, starts and minutesPlayed. ' +
            `${STANDING_LIMITATIONS_NOTE} ` +
            'Fails with not_found for an unknown clubId; a known club ' +
            'without ingested matches in scope returns an empty analysis ' +
            'with a no_ingested_matches limitation.',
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

    async execute(input: unknown): Promise<SquadAnalysisToolResult> {
        return (await this.executeWithEvidence(input)).result;
    }

    async executeWithEvidence(
        input: unknown,
    ): Promise<AgentToolOutput<SquadAnalysisToolResult, SquadAnalysis>> {
        const args = readIdArguments(
            input,
            ['clubId', 'season'],
            ['leagueId'],
        );

        let analysis: SquadAnalysis | null;

        try {
            analysis = await this.squadService.analyseSquad(args);
        } catch (error) {
            if (error instanceof InvalidSquadAnalysisQueryError) {
                throw new AgentToolError('invalid_input', error.reason);
            }

            throw error;
        }

        if (!analysis) {
            throw new AgentToolError(
                'not_found',
                `No club with clubId ${quoteId(args.clubId)} exists in the ingested data`,
            );
        }

        return {
            result: formatSquadAnalysis(analysis),
            evidence: new PrivateToolEvidence(analysis),
        };
    }
}

export function formatSquadAnalysis(
    analysis: SquadAnalysis,
): SquadAnalysisToolResult {
    const { positions, unknown, unknownEvidence } =
        analysis.positionalAnalysis;

    return {
        club: { clubId: analysis.club.clubId, name: analysis.club.name },
        scope: analysis.scope,
        matches: {
            total: analysis.matches.total,
            earliestDate: isoDate(analysis.matches.earliestKickoffAt),
            latestDate: isoDate(analysis.matches.latestKickoffAt),
            leagueIds: analysis.matches.leagueIds,
            formations: analysis.matches.formations,
        },
        observedSquad: analysis.observedSquad.map((player) => ({
            playerId: player.playerId,
            name: player.name,
            status: player.status,
            matchdaySquads: player.matchdaySquads.matches,
            matchdaySquadsWithoutAppearance:
                player.matchdaySquads.withoutAppearance,
            lastNamedDate: isoDate(player.matchdaySquads.mostRecentKickoffAt)!,
            lastAppearanceDate: isoDate(player.mostRecentAppearanceAt),
            appearances: compactAppearances(player.appearances),
            primaryPosition: player.positions.primary?.position ?? null,
            primaryTied: player.positions.primaryTied,
            startedPctOfClubMatches:
                player.positions.shareOfClubMatchesStarted.percentage,
        })),
        positionalAnalysis: {
            observedPositions: positions
                .filter((position) => position.totalStarts > 0)
                .map(compactPositionAnalysis),
            positionsWithoutStarts: positions
                .filter((position) => position.totalStarts === 0)
                .map((position) => position.position),
            unknown: unknown ? compactPositionAnalysis(unknown) : null,
            unknownEvidence,
        },
        coverage: analysis.coverage,
        ...splitLimitations(analysis.limitations, STANDING_LIMITATIONS),
    };
}

function compactPositionAnalysis(
    position: PositionAnalysis,
): CompactPositionAnalysis {
    return {
        position: position.position,
        distinctPlayers: position.distinctPlayers,
        totalStarts: position.totalStarts,
        matchesWithStarter: position.matchesWithStarter,
        players: position.players.map((player) => ({
            playerId: player.playerId,
            name: player.name,
            starts: player.starts,
            shareOfPositionStartsPct: player.shareOfPositionStarts.percentage,
            lastStartDate: isoDate(player.mostRecentStartAt)!,
        })),
    };
}
