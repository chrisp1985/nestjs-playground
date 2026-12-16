import { FOOTBALL_TOOL_NAMES } from './tools/football/football-tool-names.js';

/*
 * The tools each agent workflow may use, passed to
 * AgentOrchestrationService.run as `allowedTools`. A workflow sees and can
 * call only its own tools, even though every tool is registered in the one
 * AgentToolRegistry.
 */

/** Academy promotion assessment: unchanged from before allowlists. */
export const ACADEMY_PROMOTION_TOOLS = [
    'get_academy_player',
    'search_academy_policies',
] as const;

/**
 * For the planned transfer assessment workflow (not implemented yet):
 * read-only football intelligence over locally ingested match data.
 */
export const TRANSFER_ASSESSMENT_TOOLS = [
    FOOTBALL_TOOL_NAMES.playerStatistics,
    FOOTBALL_TOOL_NAMES.squadAnalysis,
    FOOTBALL_TOOL_NAMES.teamTacticalProfile,
    FOOTBALL_TOOL_NAMES.transferCandidateSearch,
] as const;
