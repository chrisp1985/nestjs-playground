import type {
    TransferCandidate,
    TransferCandidateSearchResult,
} from '../../../football/recruitment/transfer-candidate.dto.js';
import type { SquadAnalysis } from '../../../football/squad/squad-analysis.dto.js';
import type { PlayerStatistics } from '../../../football/statistics/player-statistics.dto.js';
import type { TeamTacticalProfile } from '../../../football/tactics/team-tactical.dto.js';
import type { AgentToolExecution } from '../../types/agent-run.type.js';
import { FOOTBALL_TOOL_NAMES } from './football-tool-names.js';

/*
 * Typed access to the private evidence of the football tools: the original
 * service results, unrounded and with image URLs, full coverage and scope.
 * Application-side only; see PrivateToolEvidence.
 */

/** The evidence each football tool retains, by tool name. */
export interface FootballToolEvidence {
    [FOOTBALL_TOOL_NAMES.playerStatistics]: PlayerStatistics;
    [FOOTBALL_TOOL_NAMES.squadAnalysis]: SquadAnalysis;
    [FOOTBALL_TOOL_NAMES.teamTacticalProfile]: TeamTacticalProfile;
    [FOOTBALL_TOOL_NAMES.transferCandidateSearch]: TransferCandidateSearchResult;
}

/** The evidence of one execution, or null if it was of another tool. */
export function footballEvidence<Name extends keyof FootballToolEvidence>(
    execution: AgentToolExecution,
    toolName: Name,
): FootballToolEvidence[Name] | null {
    // Tool names are unique in the registry, so the name fixes the type.
    return execution.toolName === toolName && execution.evidence
        ? (execution.evidence.value as FootballToolEvidence[Name])
        : null;
}

/** A player as one candidate search returned them. */
export interface CandidateObservation {
    toolCallId: string;
    /** The search: its criteria say which season and leagues were in scope. */
    search: TransferCandidateSearchResult;
    /** With a role, a complete input to SuitabilityScoringService. */
    candidate: TransferCandidate;
}

/**
 * Every time a run's searches returned the player, in execution order. Each
 * observation keeps its own search: a candidate's statistics and positions
 * cover only that search's season and leagues, so observations with
 * different scopes are alternatives to choose from, never to be added up.
 */
export function candidateObservations(
    executions: readonly AgentToolExecution[],
    playerId: string,
): CandidateObservation[] {
    return executions.flatMap((execution) => {
        const search = footballEvidence(
            execution,
            FOOTBALL_TOOL_NAMES.transferCandidateSearch,
        );
        const candidate = search?.candidates.find(
            (item) => item.playerId === playerId,
        );

        return search && candidate
            ? [{ toolCallId: execution.toolCallId, search, candidate }]
            : [];
    });
}
