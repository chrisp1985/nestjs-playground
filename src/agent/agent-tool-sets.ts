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
 * The recruiting club analysis of the transfer analysis workflow. Candidate
 * search is left out on purpose: the application, not the LLM, decides which
 * players are considered (see RecruitmentPoolService).
 */
export const CLUB_ANALYSIS_TOOLS = [
    FOOTBALL_TOOL_NAMES.playerStatistics,
    FOOTBALL_TOOL_NAMES.squadAnalysis,
    FOOTBALL_TOOL_NAMES.teamTacticalProfile,
] as const;

/** Every read-only football tool, for a workflow whose agent may search. */
export const TRANSFER_ASSESSMENT_TOOLS = [
    ...CLUB_ANALYSIS_TOOLS,
    FOOTBALL_TOOL_NAMES.transferCandidateSearch,
] as const;
