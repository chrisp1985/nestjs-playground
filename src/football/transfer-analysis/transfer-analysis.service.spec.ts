import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentLlmRequest,
  AgentLlmResponse,
} from '../../agent/agent-llm.service.js';
import { AgentOrchestrationService } from '../../agent/agent-orchestration.service.js';
import { AgentToolRegistry } from '../../agent/agent-tool-registry.service.js';
import { TRANSFER_ASSESSMENT_TOOLS } from '../../agent/agent-tool-sets.js';
import { PlayerStatisticsTool } from '../../agent/tools/football/player-statistics.tool.js';
import { SquadAnalysisTool } from '../../agent/tools/football/squad-analysis.tool.js';
import { TeamTacticalProfileTool } from '../../agent/tools/football/team-tactical-profile.tool.js';
import { TransferCandidateSearchTool } from '../../agent/tools/football/transfer-candidate-search.tool.js';
import type { AgentEvent } from '../../agent/types/agent-event.type.js';
import type {
  CandidateSearchEvidence,
  TransferCandidateRepository,
} from '../recruitment/transfer-candidate.repository.js';
import { TransferCandidateService } from '../recruitment/transfer-candidate.service.js';
import type {
  SquadAnalysisRepository,
  SquadEvidence,
} from '../squad/squad-analysis.repository.js';
import { SquadAnalysisService } from '../squad/squad-analysis.service.js';
import {
  emptyPlayerAggregate,
  type PlayerAggregate,
} from '../statistics/player-aggregation.query.js';
import type { PlayerAggregationRepository } from '../statistics/player-aggregation.repository.js';
import { PlayerStatisticsService } from '../statistics/player-statistics.service.js';
import { TEAM_TACTICAL_METRICS } from '../tactics/team-tactical-metrics.js';
import {
  decodeTeamMetricsRow,
  type TeamMatchRow,
} from '../tactics/team-tactical.query.js';
import type {
  TeamTacticalEvidence,
  TeamTacticalRepository,
} from '../tactics/team-tactical.repository.js';
import { TeamTacticalService } from '../tactics/team-tactical.service.js';
import { ClubCompetitiveContextService } from '../league-results/club-competitive-context.service.js';
import type { LeagueResultsReadRepository } from '../league-results/league-results-read.repository.js';
import { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import { storedLeague } from '../../../test/support/competitive-context.fixtures.js';
import { feeEstimate } from '../../../test/support/recruitment-evidence.fixtures.js';
import { LeagueStandingsEvidenceService } from './competitive-context/league-standings-evidence.service.js';
import { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import { DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS } from './feasibility/transfer-feasibility.thresholds.js';
import { ConfiguredRecruitmentEvidenceSource } from './recruitment-evidence/configured-recruitment-evidence.source.js';
import { RecruitmentEvidenceService } from './recruitment-evidence/recruitment-evidence.service.js';
import type { RecruitmentEvidenceSource } from './recruitment-evidence/recruitment-evidence.source.js';
import {
  noRecruitmentEvidence,
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence/recruitment-evidence.types.js';
import { SuitabilityScoringService } from './scoring/suitability-scoring.service.js';
import type {
  DraftCandidate,
  TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import { TRANSFER_ANALYSIS_DRAFT_SCHEMA } from './transfer-analysis-draft.schema.js';
import { InvalidTransferAnalysisDraftError } from './transfer-analysis-draft.validation.js';
import type {
  TransferAnalysisRequest,
  TransferRecommendation,
} from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';
import { AGENT_RUN_PROCESSING_LEASE_MS } from '../../agent/runs/agent-run.lease.js';
import {
  DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  TRANSFER_ANALYSIS_LEASE_MARGIN_MS,
  toolCallBudget,
  validateExecutionLimits,
} from './transfer-analysis.limits.js';
import {
  TRANSFER_ANALYSIS_PROMPT_CACHE,
  TransferAnalysisService,
} from './transfer-analysis.service.js';
import {
  InvalidTransferAnalysisRequestError,
  parseTransferAnalysisResult,
} from './transfer-analysis.validation.js';

/*
 * The whole workflow over the real football services, tools, registry,
 * orchestrator and scorer. Only the repositories (the database) and the LLM
 * are replaced. All data is synthetic.
 */

const SEASON = '2026/2027';
const HOME = 'c_home';
const HOME_LEAGUE = 'l_home';
const IMAGE = 'https://example.invalid/private-image.png';
const MATCHES = 12;
const day = (n: number) => new Date(Date.UTC(2026, 7, n, 15));

// --- Recruiting club -----------------------------------------------------------

function tacticalEvidence(): TeamTacticalEvidence {
  const matches: TeamMatchRow[] = Array.from({ length: MATCHES }, (_, i) => ({
    matchId: `h_${i + 1}`,
    leagueId: HOME_LEAGUE,
    kickoffAt: day(i + 1),
    status: 'finished',
    isHome: i % 2 === 0,
    goalsFor: 1,
    goalsAgainst: 1,
    hasTeamStatistics: true,
    formation: i < 8 ? '4-3-3' : '4-4-2',
    hasAdvancedStatistics: true,
  }));
  const row: Record<string, unknown> = {};

  for (const [category, definitions] of Object.entries(TEAM_TACTICAL_METRICS)) {
    for (const key of Object.keys(definitions)) {
      row[`${category}.${key}:matches`] = MATCHES;
      row[`${category}.${key}:meanMatches`] = MATCHES;
    }
  }

  Object.assign(row, {
    'creation.chancesCreated:total': 84,
    'creation.chancesCreated:perMatch': 7,
    'territory.possessionPct:value': 54.3333333,
    // Reported by no match.
    'creation.sca:matches': 0,
  });

  return {
    club: { clubId: HOME, name: 'Home FC', imageUrl: IMAGE },
    matches,
    metrics: decodeTeamMetricsRow(row, {
      clubMatches: MATCHES,
      matchesWithAdvancedStatistics: MATCHES,
    }),
  };
}

/** A striker throughout, and a centre-back who left after two matches. */
function squadEvidence(): SquadEvidence {
  const member = (playerId: string, name: string, squads: number) => ({
    playerId,
    name,
    imageUrl: IMAGE,
    matchdaySquads: squads,
    withoutAppearance: 0,
    withoutLineupEntry: 0,
    withoutPlayerStatistics: 0,
    mostRecentNamedAt: day(squads),
    mostRecentAppearanceAt: day(squads),
  });

  return {
    club: { clubId: HOME, name: 'Home FC', imageUrl: IMAGE },
    matches: Array.from({ length: MATCHES }, (_, i) => ({
      matchId: `h_${i + 1}`,
      leagueId: HOME_LEAGUE,
      kickoffAt: day(i + 1),
      hasTeamStatistics: true,
      formation: i < 8 ? '4-3-3' : '4-4-2',
      hasLineups: true,
      hasPlayerStatistics: true,
    })),
    members: [
      member('p_own', 'Owen Own', MATCHES),
      member('p_former', 'Fred Former', 2),
    ],
    startingSlots: [
      ...Array.from({ length: MATCHES }, (_, i) => ({
        matchId: `h_${i + 1}`,
        playerId: 'p_own',
        positionId: 104,
        formation: i < 8 ? '4-3-3' : '4-4-2',
        kickoffAt: day(i + 1),
      })),
      ...[1, 2].map((n) => ({
        matchId: `h_${n}`,
        playerId: 'p_former',
        positionId: 33,
        formation: '4-3-3',
        kickoffAt: day(n),
      })),
    ],
    aggregates: [
      aggregate('p_own', MATCHES, { goals: 0.1234567 }),
      aggregate('p_former', 2, {}),
    ],
  };
}

// --- Players -------------------------------------------------------------------

/**
 * A player who started every appearance, with every metric reported. Rates
 * are per 90 and default to 1; some are deliberately not representable in
 * the 3 decimals the LLM sees.
 */
function aggregate(
  playerId: string,
  matches: number,
  rates: Record<string, number>,
): PlayerAggregate {
  const base = emptyPlayerAggregate(playerId);
  const minutes = matches * 90;
  const coverage = <C extends { minutesBasis: string }>(source: C): C => ({
    ...source,
    matchesWithData: matches,
    matchesWithMinutes: matches,
    minutesWithData: minutes,
  });
  const map = <V, R>(record: Record<string, V>, fn: (key: string, v: V) => R) =>
    Object.fromEntries(
      Object.entries(record).map(([key, value]) => [key, fn(key, value)]),
    );

  return {
    ...base,
    appearances: matches,
    starts: matches,
    matchesWithLineupData: matches,
    minutesPlayed: { total: minutes, matchesWithData: matches },
    advancedMinutesPlayed: { total: minutes, matchesWithData: matches },
    additive: map(base.additive, (key, statistic) => {
      const per90 = rates[key] ?? 1;

      return {
        total: per90 * matches,
        per90,
        coverage: coverage(statistic.coverage),
      };
    }) as PlayerAggregate['additive'],
    averages: map(base.averages, (_key, statistic) => ({
      value: 7.1,
      coverage: coverage(statistic.coverage),
    })) as PlayerAggregate['averages'],
    weightedAverages: map(base.weightedAverages, (_key, statistic) => ({
      value: 84.5,
      weightTotal: 40 * matches,
      coverage: coverage(statistic.coverage),
    })) as PlayerAggregate['weightedAverages'],
  };
}

interface PoolPlayer {
  playerId: string;
  name: string;
  /** Provider position id of every start: 104 striker, 33 centre-back. */
  positionId: number;
  matches: number;
  rates: Record<string, number>;
  clubId: string;
  leagueId: string;
}

const player = (
  playerId: string,
  name: string,
  overrides: Partial<PoolPlayer> = {},
): PoolPlayer => ({
  playerId,
  name,
  positionId: 104,
  matches: 10,
  rates: {},
  clubId: `c_${playerId}`,
  leagueId: 'l_1',
  ...overrides,
});

const XG_ARCHER = 0.5123456789;

const POOL: PoolPlayer[] = [
  player('p_archer', 'Alex Archer', {
    rates: { expectedGoals: XG_ARCHER, goals: 0.55 },
  }),
  player('p_brook', 'Ben Brook', {
    rates: { expectedGoals: 0.3, goals: 0.3 },
    leagueId: 'l_2',
  }),
  player('p_cole', 'Carl Cole', { rates: { expectedGoals: 0.2, goals: 0.2 } }),
  player('p_dale', 'Dan Dale', { positionId: 33 }),
  player('p_ennis', 'Eli Ennis', { matches: 2 }),
  // Left the recruiting club after two matches.
  player('p_former', 'Fred Former', { clubId: 'c_new' }),
  // Identical evidence: only the tie-break orders them.
  player('p_tie_b', 'Toby Twin', { rates: { expectedGoals: 0.4 } }),
  player('p_tie_a', 'Tom Twin', { rates: { expectedGoals: 0.4 } }),
];

function searchEvidence(
  leagueIds: string[] | null,
  excludeClubId: string | null,
  pool: PoolPlayer[],
): CandidateSearchEvidence {
  const leagues = leagueIds ?? ['l_1', 'l_2'];

  return {
    search: {
      totalEligible: pool.length,
      excludedByClub: 0,
      excludedWithAmbiguousClubEvidence: 0,
      playersInScope: 200,
      candidates: pool.map((item, index) => ({
        rank: index + 1,
        playerId: item.playerId,
        name: item.name,
        imageUrl: IMAGE,
        sortValue: item.matches * 90,
        aggregate: aggregate(item.playerId, item.matches, item.rates),
      })),
    },
    leagueCoverage: leagues.map((leagueId) => ({
      leagueId,
      name: `League ${leagueId}`,
      matches: 40,
      earliestKickoffAt: day(1),
      latestKickoffAt: day(28),
      matchesWithPlayerStatistics: 40,
      matchesWithAdvancedStatistics: 40,
      matchesWithLineups: 40,
    })),
    excludedClub:
      excludeClubId === HOME
        ? { clubId: HOME, name: 'Home FC', imageUrl: IMAGE }
        : null,
    clubs: [],
    leagues: [],
    startingSlots: pool.flatMap((item) =>
      Array.from({ length: item.matches }, (_, i) => ({
        matchId: `${item.playerId}_${i}`,
        playerId: item.playerId,
        positionId: item.positionId,
        formation: '4-3-3',
        kickoffAt: day(i + 1),
      })),
    ),
    recentAppearances: pool.map((item) => ({
      playerId: item.playerId,
      matchId: `${item.playerId}_last`,
      kickoffAt: day(27),
      clubId: item.clubId,
      clubName: `Club ${item.clubId}`,
      clubImageUrl: IMAGE,
      leagueId: item.leagueId,
      leagueName: `League ${item.leagueId}`,
      withinRecruitmentLeagues: true,
      isLatestInSeason: true,
      isLatestInScope: true,
    })),
  };
}

// --- Agent ---------------------------------------------------------------------

type Step = { tool: string; input: Record<string, unknown> } | string;

const tactical = (input: Record<string, unknown> = {}): Step => ({
  tool: 'get_team_tactical_profile',
  input: { clubId: HOME, season: SEASON, leagueId: HOME_LEAGUE, ...input },
});
const squad = (input: Record<string, unknown> = {}): Step => ({
  tool: 'get_squad_analysis',
  input: { clubId: HOME, season: SEASON, leagueId: HOME_LEAGUE, ...input },
});
const search = (input: Record<string, unknown> = {}): Step => ({
  tool: 'search_transfer_candidates',
  input: {
    season: SEASON,
    leagueIds: ['l_1', 'l_2'],
    excludeClubId: HOME,
    positions: ['striker'],
    minMinutes: 90,
    ...input,
  },
});
const ownPlayer = (playerId: string): Step => ({
  tool: 'get_player_statistics',
  input: { playerId, season: SEASON, leagueId: HOME_LEAGUE, clubId: HOME },
});

const REQUEST: TransferAnalysisRequest = {
  clubId: HOME,
  season: SEASON,
  leagueId: HOME_LEAGUE,
  recruitmentLeagueIds: ['l_1', 'l_2'],
  recommendationCount: 2,
  positions: ['striker'],
};

function proposal(
  playerId: string,
  name: string,
  overrides: Partial<DraftCandidate> = {},
): DraftCandidate {
  return {
    playerId,
    role: {
      position: 'striker',
      description: 'A penalty-box striker to add goals.',
    },
    relevantMetrics: ['goals.total'],
    explanation: `${name} offers high shot volume in the searched leagues.`,
    strengths: [`${name} gets into scoring positions often.`],
    risks: ['Output against stronger opposition is not observed.'],
    uncertainties: ['A different league from the recruiting club.'],
    ...overrides,
  };
}

function draft(
  candidates: DraftCandidate[],
  overrides: Partial<TransferAnalysisDraft> = {},
): TransferAnalysisDraft {
  return {
    executiveSummary:
      'Home FC rely on one striker; two alternatives stand out.',
    tacticalAssessment: {
      status: 'assessed',
      summary: 'A possession side that mostly lines up 4-3-3.',
      characteristics: [
        {
          statement: 'Mostly 4-3-3.',
          evidence: [{ kind: 'formation', formation: '4-3-3' }],
        },
        {
          statement: 'Keeps the ball.',
          evidence: [
            {
              kind: 'team_metric',
              metric: 'territory.possessionPct',
              measure: 'value',
            },
          ],
        },
      ],
      limitations: [],
    },
    squadNeeds: [
      {
        position: 'striker',
        priority: 'high',
        rationale: 'One player made every start up front.',
        evidence: [
          { kind: 'position_usage', position: 'striker' },
          {
            kind: 'team_metric',
            metric: 'creation.chancesCreated',
            measure: 'per_match',
          },
        ],
      },
    ],
    candidates,
    shortfallReason: null,
    missingEvidence: [],
    ...overrides,
  };
}

function setup(
  options: {
    pool?: PoolPlayer[];
    structuredOutput?: boolean;
    promptCaching?: boolean;
    findLeagueResults?: LeagueResultsReadRepository['findLeagueResults'];
    evidence?: Partial<RecruitmentEvidenceRecords>;
    findEvidence?: RecruitmentEvidenceSource['findEvidence'];
  } = {},
) {
  // No league results are stored unless a test provides them.
  const findLeagueResults = vi.fn<
    LeagueResultsReadRepository['findLeagueResults']
  >(options.findLeagueResults ?? (async () => null));
  // No recruitment evidence is recorded unless a test provides it.
  const evidenceSource = new ConfiguredRecruitmentEvidenceSource({
    ...noRecruitmentEvidence(),
    ...options.evidence,
  });
  const findEvidence = vi.fn<RecruitmentEvidenceSource['findEvidence']>(
    options.findEvidence ?? ((query) => evidenceSource.findEvidence(query)),
  );
  const tacticalRepository = {
    loadEvidence: vi.fn<TeamTacticalRepository['loadEvidence']>(
      async ({ clubId }) => (clubId === HOME ? tacticalEvidence() : null),
    ),
  };
  const squadRepository = {
    loadEvidence: vi.fn<SquadAnalysisRepository['loadEvidence']>(
      async ({ clubId }) => (clubId === HOME ? squadEvidence() : null),
    ),
  };
  const playerRepository = {
    findPlayer: vi.fn(async (playerId: string) => ({
      playerId,
      name: playerId,
      imageUrl: IMAGE,
    })),
    aggregate: vi.fn(async ({ playerIds }: { playerIds: string[] }) => ({
      aggregates: playerIds.map((id) =>
        aggregate(id, MATCHES, { goals: 0.1234567 }),
      ),
      clubs: [],
    })),
  };
  const candidateRepository = {
    search: vi.fn<TransferCandidateRepository['search']>(async ({ criteria }) =>
      searchEvidence(
        criteria.leagueIds,
        criteria.excludeClubId,
        options.pool ?? POOL,
      ),
    ),
  };
  const registry = new AgentToolRegistry([
    new PlayerStatisticsTool(
      new PlayerStatisticsService(
        playerRepository as unknown as PlayerAggregationRepository,
      ),
    ),
    new SquadAnalysisTool(
      new SquadAnalysisService(
        squadRepository as unknown as SquadAnalysisRepository,
      ),
    ),
    new TeamTacticalProfileTool(
      new TeamTacticalService(
        tacticalRepository as unknown as TeamTacticalRepository,
      ),
    ),
    new TransferCandidateSearchTool(
      new TransferCandidateService(
        candidateRepository as unknown as TransferCandidateRepository,
      ),
    ),
  ]);
  const requests: AgentLlmRequest[] = [];
  let script: Step[] = [];
  const complete = vi.fn(
    async (request: AgentLlmRequest): Promise<AgentLlmResponse> => {
      requests.push({
        ...request,
        messages: structuredClone(request.messages),
      });
      const step = script.shift();

      if (step === undefined) {
        throw new Error('Script exhausted');
      }

      const usage = { input_tokens: 100, output_tokens: 10 };

      return (
        typeof step === 'string'
          ? {
              content: [{ type: 'text', text: step }],
              stop_reason: 'end_turn',
              usage,
            }
          : {
              content: [
                {
                  type: 'tool_use',
                  id: `toolu_${requests.length}`,
                  name: step.tool,
                  input: step.input,
                },
              ],
              stop_reason: 'tool_use',
              usage,
            }
      ) as AgentLlmResponse;
    },
  );
  const agent = new AgentOrchestrationService({ complete }, registry);
  const run = vi.spyOn(agent, 'run');
  const scoring = new SuitabilityScoringService();
  const service = new TransferAnalysisService(
    agent,
    scoring,
    new LeagueStandingsEvidenceService(
      new ClubCompetitiveContextService({
        findLeagueResults,
      } as unknown as LeagueResultsReadRepository),
    ),
    new CompetitiveContextAssessmentService(),
    new RecruitmentEvidenceService({ findEvidence }),
    new TransferFeasibilityService(DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS),
    DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
    options.structuredOutput,
    options.promptCaching,
  );

  async function analyse(
    steps: Step[],
    final: TransferAnalysisDraft | string,
    request: TransferAnalysisRequest = REQUEST,
  ) {
    script = [
      ...steps,
      typeof final === 'string' ? final : JSON.stringify(final),
    ];
    const events: AgentEvent[] = [];
    const output = await service.analyse(request, (event) => {
      events.push(event);
    });

    return { ...output, events };
  }

  return {
    analyse,
    run,
    complete,
    requests,
    scoring,
    candidateRepository,
    playerRepository,
    findLeagueResults,
    findEvidence,
  };
}

const CLUB_STEPS = [tactical(), squad()];

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(TransferAnalysisFailedError);

  return error as TransferAnalysisFailedError;
}

// --- Tests ---------------------------------------------------------------------

describe('TransferAnalysisService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('request and agent run', () => {
    it('rejects an invalid request before running the agent', async () => {
      const { analyse, run } = setup();

      await expect(
        analyse([], draft([]), { ...REQUEST, recommendationCount: 0 }),
      ).rejects.toBeInstanceOf(InvalidTransferAnalysisRequestError);
      expect(run).not.toHaveBeenCalled();
    });

    it('runs the agent with the transfer prompt, tools and limits', async () => {
      const { analyse, run, requests } = setup();

      await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
        { ...REQUEST, recruitmentLeagueIds: ['l_2', 'l_1', 'l_2'] },
      );

      const [options] = run.mock.calls[0];

      expect(options.allowedTools).toBe(TRANSFER_ASSESSMENT_TOOLS);
      expect(options.systemPrompt).toContain('transfer');
      expect(options).toMatchObject(DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS);
      // Normalised criteria as data, with the reachable tool budget.
      expect(JSON.parse(options.userPrompt.split('\n\n')[0].slice(10))).toEqual(
        {
          clubId: HOME,
          season: SEASON,
          leagueId: HOME_LEAGUE,
          recruitmentLeagueIds: ['l_2', 'l_1'],
          recommendationCount: 2,
          positions: ['striker'],
        },
      );
      expect(options.userPrompt).toContain(
        'Maximum candidates: 4 in total, across the requested position, reserves included.',
      );
      expect(options.userPrompt).toContain('Tool call budget: 23');
      expect(new Set(requests[0].tools.map((tool) => tool.name))).toEqual(
        new Set(TRANSFER_ASSESSMENT_TOOLS),
      );
      expect(requests[0]).toMatchObject({
        maxOutputTokens: 16_000,
        timeoutMs: 150_000,
      });
    });

    it('requests the draft schema as structured output on every LLM call', async () => {
      const { analyse, run, requests } = setup();

      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(run.mock.calls[0][0].outputSchema).toBe(
        TRANSFER_ANALYSIS_DRAFT_SCHEMA,
      );
      // Two club tools, one search, then the structured final answer.
      expect(requests).toHaveLength(4);

      for (const request of requests) {
        expect(request.outputSchema).toBe(TRANSFER_ANALYSIS_DRAFT_SCHEMA);
        expect(new Set(request.tools.map((tool) => tool.name))).toEqual(
          new Set(TRANSFER_ASSESSMENT_TOOLS),
        );
      }

      // The structured draft is still verified, scored and ranked.
      expect(result.recommendations.map((item) => item.rank)).toEqual([1, 2]);
    });

    it('sends no output schema when structured output is turned off', async () => {
      const { analyse, run, requests } = setup({ structuredOutput: false });

      await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(run.mock.calls[0][0]).not.toHaveProperty('outputSchema');

      for (const request of requests) {
        expect(request).not.toHaveProperty('outputSchema');
      }
    });

    it('uses five-minute automatic prompt caching on every LLM call by default', async () => {
      const { analyse, run, requests } = setup();

      const { result, usage } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(run.mock.calls[0][0].promptCaching).toEqual({
        type: 'automatic',
        ttl: '5m',
      });
      expect(requests).toHaveLength(4);

      for (const request of requests) {
        expect(request.promptCaching).toBe(TRANSFER_ANALYSIS_PROMPT_CACHE);
        // Structured output is unaffected.
        expect(request.outputSchema).toBe(TRANSFER_ANALYSIS_DRAFT_SCHEMA);
      }

      // Each call resends the whole conversation so far.
      expect(requests.map((request) => request.messages.length)).toEqual([
        1, 3, 5, 7,
      ]);
      expect(result.recommendations.map((item) => item.rank)).toEqual([1, 2]);
      expect(usage).toMatchObject({
        llmCalls: 4,
        inputTokens: 400,
        uncachedInputTokens: 400,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 40,
      });
    });

    it('sends no prompt caching when it is turned off', async () => {
      const { analyse, run, requests } = setup({ promptCaching: false });

      await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(run.mock.calls[0][0]).not.toHaveProperty('promptCaching');

      for (const request of requests) {
        expect(request).not.toHaveProperty('promptCaching');
        expect(request.outputSchema).toBe(TRANSFER_ANALYSIS_DRAFT_SCHEMA);
      }
    });

    it('rejects a draft with unsupported fields if one still arrives', async () => {
      const { analyse } = setup();
      const output = draft([proposal('p_archer', 'Alex Archer')]);

      (output.squadNeeds[0] as unknown as Record<string, unknown>).search = {
        sort: 'goals.per90',
      };

      const error = await analyse([...CLUB_STEPS, search()], output).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(InvalidTransferAnalysisDraftError);
      expect((error as InvalidTransferAnalysisDraftError).issues).toContain(
        'squadNeeds[0] has unsupported fields: search',
      );
    });

    it('rejects malformed model output without repairing it', async () => {
      const { analyse, complete } = setup();

      await expect(
        analyse(CLUB_STEPS, 'Here is my analysis: strikers.'),
      ).rejects.toBeInstanceOf(InvalidTransferAnalysisDraftError);
      await expect(
        // Sent as raw model text: the extra field makes it no valid draft.
        analyse(
          CLUB_STEPS,
          JSON.stringify({
            ...draft([]),
            candidates: [{ ...proposal('p_archer', 'A'), score: 99 }],
          }),
        ),
      ).rejects.toBeInstanceOf(InvalidTransferAnalysisDraftError);
      // Two club calls and one answer per analysis, and nothing more.
      expect(complete).toHaveBeenCalledTimes(6);
    });

    it('rejects tactical limitations given as strings, after the agent completed', async () => {
      // The first live run: limitations in the shape of missingEvidence.
      const { analyse, run } = setup();
      const malformed = {
        ...draft([], {
          shortfallReason: 'Too few matches.',
          missingEvidence: ['More matches of the club.'],
        }),
        tacticalAssessment: {
          ...draft([]).tacticalAssessment,
          limitations: ['Only two matches ingested', 'No pressing data'],
        },
      } as unknown as TransferAnalysisDraft;

      const error = await analyse(CLUB_STEPS, malformed).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(InvalidTransferAnalysisDraftError);
      expect((error as InvalidTransferAnalysisDraftError).issues).toEqual([
        'tacticalAssessment.limitations[0] must be an object',
        'tacticalAssessment.limitations[1] must be an object',
      ]);

      // The agent run itself succeeded: the workflow failed after it.
      await expect(run.mock.results[0].value).resolves.toMatchObject({
        response: JSON.stringify(malformed),
      });
    });

    it('verifies tactical limitations given as evidence-backed observations', async () => {
      const { analyse } = setup();
      const limitation = {
        statement: 'Creates few chances for a possession side.',
        evidence: [
          {
            kind: 'team_metric' as const,
            metric: 'creation.chancesCreated',
            measure: 'per_match' as const,
          },
        ],
      };
      const { result } = await analyse(
        CLUB_STEPS,
        draft([], {
          tacticalAssessment: {
            ...draft([]).tacticalAssessment,
            limitations: [limitation],
          },
          squadNeeds: [],
          executiveSummary: 'A possession side that creates little.',
          shortfallReason: 'No search was justified.',
          missingEvidence: ['Candidate searches for a need.'],
        }),
      );

      expect(result.tacticalAssessment.limitations).toEqual([
        {
          statement: limitation.statement,
          evidence: [
            expect.objectContaining({
              kind: 'team_metric',
              metric: 'creation.chancesCreated',
              measure: 'per_match',
            }),
          ],
        },
      ]);
    });

    it('completes an insufficient-evidence draft for a club with match data', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        CLUB_STEPS,
        draft([], {
          executiveSummary: 'Too few matches to judge the club.',
          tacticalAssessment: {
            status: 'insufficient_evidence',
            summary: 'A handful of matches in a 4-3-3; not conclusive.',
            characteristics: [],
            limitations: [],
          },
          squadNeeds: [],
          shortfallReason: 'No need could be identified from so few matches.',
          missingEvidence: ['More matches of the club this season.'],
        }),
      );

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(result).toMatchObject({
        outcome: 'insufficient_evidence',
        tacticalAssessment: {
          status: 'insufficient_evidence',
          characteristics: [],
          limitations: [],
        },
        recommendations: [],
        missingEvidence: ['More matches of the club this season.'],
      });
    });

    it('propagates agent failures', async () => {
      const { analyse } = setup();

      await expect(analyse([], '')).rejects.toThrow();
    });

    it('forwards execution events without private evidence', async () => {
      const { analyse } = setup();
      const { result, events, usage } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(events.map((event) => event.type)).toEqual(
        expect.arrayContaining(['tool_started', 'tool_completed']),
      );
      expect(
        events.filter((event) => event.type === 'tool_completed'),
      ).toHaveLength(3);
      expect(usage).toMatchObject({ llmCalls: 4, toolCalls: 3 });

      for (const exposed of [
        JSON.stringify(events),
        JSON.stringify(result),
        inspect(result, { depth: null }),
      ]) {
        expect(exposed).not.toContain(IMAGE);
      }
    });
  });

  describe('assembly from verified evidence', () => {
    it('builds a valid report from the original service results', async () => {
      const { analyse, scoring } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_brook', 'Ben Brook'),
          proposal('p_archer', 'Alex Archer'),
        ]),
      );

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(result.outcome).toBe('recommendations');
      expect(result.shortfall).toBeNull();
      // Ranked by score, not by the draft's order.
      expect(result.recommendations.map((item) => item.player)).toEqual([
        { playerId: 'p_archer', name: 'Alex Archer' },
        { playerId: 'p_brook', name: 'Ben Brook' },
      ]);

      const [archer, brook] = result.recommendations;

      expect(archer).toMatchObject({
        rank: 1,
        mostRecentObservedClub: {
          status: 'observed',
          club: { clubId: 'c_p_archer', name: 'Club c_p_archer' },
          lastAppearanceDate: '2026-08-27',
        },
        league: { leagueId: 'l_1', name: 'League l_1' },
        observedPositions: {
          lineupStarts: 10,
          primary: 'striker',
          secondary: [],
        },
      });
      expect(brook.league.leagueId).toBe('l_2');

      // The scorer's own result for the original candidate, unrounded.
      const original = scoring.score({
        ...(await searchCandidate('p_archer')),
        role: 'striker',
      });

      expect(original.status).toBe('scored');
      expect(archer.suitability).toEqual(
        original.status === 'scored' && original.suitability,
      );
      expect(statistic(archer, 'expectedGoals.per90')).toBe(XG_ARCHER);
      // Required by the profile, though the draft named only goals.total.
      expect(archer.statistics.map((item) => item.metric)).toEqual(
        expect.arrayContaining([
          'expectedGoals.per90',
          'goals.per90',
          'appearances',
          'minutesPlayed',
          'goals.total',
        ]),
      );
      expect(statistic(archer, 'goals.total')).toBeCloseTo(5.5);

      expect(result.tacticalAssessment.formations).toEqual([
        { formation: '4-3-3', matches: 8, proportion: 8 / 12 },
        { formation: '4-4-2', matches: 4, proportion: 4 / 12 },
      ]);
      expect(result.tacticalAssessment.characteristics[1].evidence).toEqual([
        {
          kind: 'team_metric',
          metric: 'territory.possessionPct',
          measure: 'value',
          value: 54.3333333,
          coverage: expect.objectContaining({ matchesWithData: MATCHES }),
        },
      ]);
      expect(result.squadNeeds[0].evidence[0]).toEqual({
        kind: 'position_usage',
        position: 'striker',
        totalStarts: MATCHES,
        distinctPlayers: 1,
        matchesWithStarter: MATCHES,
        clubMatches: MATCHES,
      });
      expect(result.dataCoverage).toEqual({
        targetClubMatches: MATCHES,
        targetClubMatchesWithAdvancedStatistics: MATCHES,
        targetClubMatchesWithLineups: MATCHES,
        recruitmentMatches: 80,
        candidatesConsidered: POOL.length,
        earliestKickoffDate: '2026-08-01',
        latestKickoffDate: '2026-08-28',
      });
      expect(result.limitations.map((item) => item.code)).toEqual([
        'observed_performance_only',
        'no_contract_wage_valuation_or_availability_data',
        'ingested_matches_not_full_season',
        // creation.sca is reported by none of the club's matches.
        'partial_metric_coverage',
        'provisional_position_mapping',
        'heuristic_suitability_scores',
        'feasibility_assessed_separately',
      ]);
    });

    it("takes squad players' statistics from retrieved evidence only", async () => {
      const { analyse } = setup();
      const withPlayerMetric = draft(
        [proposal('p_archer', 'Alex Archer'), proposal('p_brook', 'Ben Brook')],
        {
          squadNeeds: [
            {
              ...draft([]).squadNeeds[0],
              evidence: [
                {
                  kind: 'player_metric',
                  playerId: 'p_own',
                  metric: 'goals.per90',
                },
              ],
            },
          ],
        },
      );

      const error = await failure(
        analyse([...CLUB_STEPS, search()], withPlayerMetric),
      );

      expect(error.code).toBe('unverifiable_output');
      expect(error.issues[0]).toMatch(/not retrieved/);

      const { result } = await analyse(
        [...CLUB_STEPS, ownPlayer('p_own'), search()],
        withPlayerMetric,
      );

      expect(result.squadNeeds[0].evidence).toEqual([
        {
          kind: 'player_metric',
          playerId: 'p_own',
          statistic: expect.objectContaining({
            metric: 'goals.per90',
            value: 0.1234567,
          }),
        },
      ]);
    });

    it('breaks ties by confidence, minutes and then player id', async () => {
      const { analyse } = setup();
      const twins = [
        proposal('p_tie_b', 'Toby Twin'),
        proposal('p_tie_a', 'Tom Twin'),
      ];
      const first = await analyse([...CLUB_STEPS, search()], draft(twins));
      const second = await analyse(
        [...CLUB_STEPS, search()],
        draft(twins.toReversed()),
      );

      for (const { result } of [first, second]) {
        expect(
          result.recommendations.map((item) => item.player.playerId),
        ).toEqual(['p_tie_a', 'p_tie_b']);
        expect(result.recommendations[0].suitability.score).toBe(
          result.recommendations[1].suitability.score,
        );
      }
    });
  });

  describe('scope verification', () => {
    it.each([
      ['club', tactical({ clubId: 'c_other' })],
      ['league', tactical({ leagueId: 'l_other' })],
      ['season', tactical({ season: '2025/2026' })],
    ])('ignores a tactical profile of another %s', async (_scope, step) => {
      const { analyse } = setup();
      const error = await failure(
        analyse(
          [step, squad(), search()],
          draft([
            proposal('p_archer', 'Alex Archer'),
            proposal('p_brook', 'Ben Brook'),
          ]),
        ),
      );

      expect(error.code).toBe('unverifiable_output');
      expect(error.issues[0]).toMatch(/get_team_tactical_profile/);
    });

    it('accepts recruitment leagues in any order', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search({ leagueIds: ['l_2', 'l_1'] })],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(result.recommendations).toHaveLength(2);
    });

    it.each([
      ['without the club exclusion', { excludeClubId: undefined }],
      ['over other leagues', { leagueIds: ['l_1'] }],
      ['in another season', { season: '2025/2026' }],
    ])('does not use candidates from a search %s', async (_name, input) => {
      const { analyse } = setup();
      const error = await failure(
        analyse(
          [...CLUB_STEPS, search(input)],
          draft([
            proposal('p_archer', 'Alex Archer'),
            proposal('p_brook', 'Ben Brook'),
          ]),
        ),
      );

      expect(error.code).toBe('unverifiable_output');
      expect(error.issues).toEqual([
        'no candidate search used the requested season, recruitment leagues and club exclusion',
      ]);
    });

    it('uses the qualifying observation when searches differ in scope', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search({ leagueIds: ['l_1'] }), search()],
        draft([
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(result.recommendations).toHaveLength(2);
      // The narrower search is not counted, nor merged.
      expect(result.dataCoverage.recruitmentMatches).toBe(80);
    });

    it('excludes a candidate whose same-scope observations conflict', async () => {
      const { analyse, candidateRepository } = setup();
      let calls = 0;

      candidateRepository.search.mockImplementation(async ({ criteria }) => {
        calls += 1;
        const pool = POOL.map((item) =>
          item.playerId === 'p_archer' && calls > 1
            ? { ...item, matches: 11 }
            : item,
        );

        return searchEvidence(criteria.leagueIds, criteria.excludeClubId, pool);
      });

      const { result } = await analyse(
        [
          ...CLUB_STEPS,
          search(),
          search({ positions: ['striker', 'left_wing'] }),
        ],
        draft([proposal('p_archer', 'Alex Archer')], {
          shortfallReason: 'Only one striker stood out.',
        }),
      );

      expect(result.outcome).toBe('insufficient_evidence');
      expect(result.missingEvidence[0]).toMatch(
        /Alex Archer: searches of the same scope returned conflicting evidence/,
      );
    });
  });

  describe('candidate verification', () => {
    it('rejects the draft when it invents a candidate', async () => {
      const { analyse } = setup();
      const error = await failure(
        analyse(
          [...CLUB_STEPS, search()],
          draft([
            proposal('p_archer', 'Alex Archer'),
            proposal('p_ghost', 'Gary Ghost'),
          ]),
        ),
      );

      expect(error).toMatchObject({
        code: 'unverifiable_output',
        issues: ['candidate p_ghost was not returned by any search'],
      });
    });

    it.each([
      ['an unobserved formation', { kind: 'formation', formation: '3-5-2' }],
      [
        'an unobserved position',
        { kind: 'position_usage', position: 'unknown' },
      ],
      [
        'a player outside the squad',
        { kind: 'player_metric', playerId: 'p_archer', metric: 'appearances' },
      ],
    ])('rejects the draft when it cites %s', async (_name, reference) => {
      const { analyse } = setup();
      const base = draft([
        proposal('p_archer', 'Alex Archer'),
        proposal('p_brook', 'Ben Brook'),
      ]);
      const error = await failure(
        analyse([...CLUB_STEPS, search()], {
          ...base,
          squadNeeds: [
            {
              ...base.squadNeeds[0],
              evidence: [reference as never],
            },
          ],
        }),
      );

      expect(error.code).toBe('unverifiable_output');
      expect(error.issues[0]).toMatch(/^squadNeeds\[0\]\.evidence\[0\]: /);
    });

    it('rejects a claim that rests only on unreported values', async () => {
      const { analyse } = setup();
      const base = draft([
        proposal('p_archer', 'Alex Archer'),
        proposal('p_brook', 'Ben Brook'),
      ]);
      const error = await failure(
        analyse([...CLUB_STEPS, search()], {
          ...base,
          squadNeeds: [
            {
              ...base.squadNeeds[0],
              evidence: [
                {
                  kind: 'team_metric',
                  metric: 'creation.sca',
                  measure: 'total',
                },
              ],
            },
          ],
        }),
      );

      expect(error.issues).toEqual([
        'squadNeeds[0].evidence has no reported value to support the claim',
      ]);
    });

    it("excludes a player observed in the recruiting club's squad", async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_former', 'Fred Former'),
          proposal('p_archer', 'Alex Archer'),
          proposal('p_brook', 'Ben Brook'),
        ]),
      );

      expect(
        result.recommendations.map((item) => item.player.playerId),
      ).toEqual(['p_archer', 'p_brook']);
    });

    it('excludes a role without observed starts, using a reserve', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_dale', 'Dan Dale'),
          proposal('p_archer', 'Alex Archer'),
          proposal('p_cole', 'Carl Cole'),
        ]),
      );

      expect(
        result.recommendations.map((item) => item.player.playerId),
      ).toEqual(['p_archer', 'p_cole']);
      expect(result.shortfall).toBeNull();
    });

    it('excludes a candidate whose texts name another candidate', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft([
          proposal('p_archer', 'Alex Archer', {
            explanation: 'Better than Ben Brook in the air.',
          }),
          proposal('p_brook', 'Ben Brook'),
          proposal('p_cole', 'Carl Cole'),
        ]),
      );

      expect(
        result.recommendations.map((item) => item.player.playerId),
      ).toEqual(['p_brook', 'p_cole']);
    });

    it('rejects a summary that names a candidate not recommended', async () => {
      const { analyse } = setup();
      const error = await failure(
        analyse(
          [...CLUB_STEPS, search()],
          draft(
            [
              proposal('p_archer', 'Alex Archer'),
              proposal('p_ennis', 'Eli Ennis'),
            ],
            { executiveSummary: 'Eli Ennis is the standout option.' },
          ),
        ),
      );

      expect(error.issues).toEqual([
        'executiveSummary names candidate p_ennis, who is not recommended',
      ]);
    });
  });

  describe('shortfalls', () => {
    it('reports too little evidence as a shortfall, with reasons', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft(
          [
            proposal('p_archer', 'Alex Archer'),
            proposal('p_ennis', 'Eli Ennis'),
          ],
          {
            shortfallReason: 'Few strikers have enough minutes.',
            executiveSummary: 'One striker stands out.',
          },
        ),
        { ...REQUEST, recommendationCount: 3 },
      );

      expect(result.outcome).toBe('recommendations');
      expect(result.shortfall).toEqual({
        requested: 3,
        provided: 1,
        reason: expect.stringMatching(
          /^Few strikers have enough minutes\. 1 of 2 proposed candidates did not pass verification or scoring\. Eli Ennis: /,
        ),
      });
      expect(result.missingEvidence).toEqual([
        expect.stringMatching(/^Eli Ennis: /),
      ]);
      expect(result.limitations.map((item) => item.code)).not.toContain(
        'small_sample',
      );
    });

    it('ignores a redundant shortfall reason when enough candidates are proposed and all pass', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft(
          [
            proposal('p_brook', 'Ben Brook'),
            proposal('p_archer', 'Alex Archer'),
          ],
          { shortfallReason: 'Could not find a third option.' },
        ),
      );

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(result.recommendations).toHaveLength(2);
      expect(result.shortfall).toBeNull();
    });

    it('derives the shortfall from exclusions, not a redundant draft reason', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [...CLUB_STEPS, search()],
        draft(
          [
            proposal('p_archer', 'Alex Archer'),
            proposal('p_ennis', 'Eli Ennis'),
          ],
          {
            shortfallReason: 'Strikers are scarce this season.',
            executiveSummary: 'One striker stands out.',
          },
        ),
      );

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(
        result.recommendations.map((item) => item.player.playerId),
      ).toEqual(['p_archer']);
      expect(result.shortfall).toEqual({
        requested: 2,
        provided: 1,
        reason: expect.stringMatching(
          /^1 of 2 proposed candidates did not pass verification or scoring\. Eli Ennis: /,
        ),
      });
      expect(result.shortfall?.reason).not.toContain('scarce');
    });

    it('reports an unknown club as insufficient evidence', async () => {
      const { analyse } = setup();
      const { result } = await analyse(
        [tactical({ clubId: 'c_unknown' })],
        draft([], {
          executiveSummary: 'The club is not in the data.',
          tacticalAssessment: {
            status: 'insufficient_evidence',
            summary: 'No matches.',
            characteristics: [],
            limitations: [],
          },
          squadNeeds: [],
          shortfallReason: 'The club could not be analysed.',
          missingEvidence: ['Matches of the club.'],
        }),
        { ...REQUEST, clubId: 'c_unknown' },
      );

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(result).toMatchObject({
        outcome: 'insufficient_evidence',
        recommendations: [],
        shortfall: { requested: 2, provided: 0 },
        missingEvidence: ['Matches of the club.'],
      });
      expect(result.limitations).toContainEqual({
        code: 'target_club_data_incomplete',
        message: 'The club is not in the ingested data.',
      });
    });

    it('fails, rather than reporting a shortfall, when a tool failed', async () => {
      const { analyse, candidateRepository } = setup();

      candidateRepository.search.mockRejectedValue(
        new Error('connection refused'),
      );

      const error = await failure(
        analyse(
          [...CLUB_STEPS, search()],
          draft([], {
            shortfallReason: 'No candidates could be found.',
            missingEvidence: ['Candidates.'],
          }),
        ),
      );

      expect(error).toMatchObject({
        code: 'tool_failure',
        issues: ['search_transfer_candidates failed'],
      });
    });

    it('fails when the agent skipped the candidate search', async () => {
      const { analyse } = setup();
      const error = await failure(
        analyse(
          CLUB_STEPS,
          draft([], {
            shortfallReason: 'None found.',
            missingEvidence: ['Candidates.'],
          }),
        ),
      );

      expect(error.code).toBe('unverifiable_output');
    });

    it('fails when the club evidence was never retrieved', async () => {
      const { analyse } = setup();
      const error = await failure(
        analyse(
          [squad(), search()],
          draft([
            proposal('p_archer', 'Alex Archer'),
            proposal('p_brook', 'Ben Brook'),
          ]),
        ),
      );

      expect(error.issues).toEqual([
        'get_team_tactical_profile was not retrieved for the requested club, season and league scope',
      ]);
    });
  });
});

describe('competitive context of recommendations', () => {
  const proposals = [
    proposal('p_archer', 'Alex Archer'),
    proposal('p_brook', 'Ben Brook'),
    proposal('p_cole', 'Carl Cole'),
  ];
  const STEPS = [...CLUB_STEPS, search()];
  const request = { ...REQUEST, recommendationCount: 3 };
  const leagues: LeagueResultsReadRepository['findLeagueResults'] = async (
    leagueId,
  ) =>
    leagueId === HOME_LEAGUE
      ? storedLeague(HOME_LEAGUE, { [HOME]: 'WLLLL', c_p_archer: 'WWWWW' })
      : leagueId === 'l_1'
        ? storedLeague('l_1', { c_p_archer: 'WWWWW', c_p_cole: 'DDDDD' })
        : null;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('reads each distinct league once, after the agent, however many candidates share it', async () => {
    const { analyse, findLeagueResults, requests } = setup({
      findLeagueResults: leagues,
    });
    const { result } = await analyse(STEPS, draft(proposals), request);

    expect(result.recommendations).toHaveLength(3);
    // Archer and Cole share l_1; the recruiting club serves all three.
    expect(findLeagueResults.mock.calls.toSorted()).toEqual([
      ['l_1', SEASON],
      ['l_2', SEASON],
      [HOME_LEAGUE, SEASON],
    ]);
    expect(JSON.stringify(requests)).not.toContain('pointsPerGame');
  });

  it('reports each candidate club, and missing snapshots, in a valid result', async () => {
    const { analyse } = setup({ findLeagueResults: leagues });
    const { result } = await analyse(STEPS, draft(proposals), request);
    const contexts = new Map(
      result.recommendations.map((item) => [
        item.player.playerId,
        item.competitiveContext,
      ]),
    );

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(contexts.get('p_archer')).toMatchObject({
      evidenceAvailability: 'complete',
      targetClub: { club: { clubId: HOME, name: 'Home FC' } },
      candidateClub: { standing: { pointsPerGame: 3 } },
      comparison: { kind: 'cross_league' },
      sportingBarrier: { status: 'not_assessed' },
    });
    expect(contexts.get('p_brook')).toMatchObject({
      evidenceAvailability: 'partial',
      candidateClub: { reason: 'no_stored_results' },
      comparison: { kind: 'not_compared' },
    });
  });

  it('compares a candidate from the same league', async () => {
    const { analyse, findLeagueResults } = setup({
      findLeagueResults: leagues,
      pool: POOL.map((item) => ({ ...item, leagueId: HOME_LEAGUE })),
    });
    const { result } = await analyse(
      [...CLUB_STEPS, search({ leagueIds: [HOME_LEAGUE] })],
      draft([proposals[0]]),
      {
        ...REQUEST,
        recruitmentLeagueIds: [HOME_LEAGUE],
        recommendationCount: 1,
      },
    );

    expect(findLeagueResults).toHaveBeenCalledTimes(1);
    expect(result.recommendations[0].competitiveContext).toMatchObject({
      comparison: { kind: 'same_league', performance: 'target_lower' },
      sportingBarrier: { status: 'possible' },
    });
  });

  it('chooses no club for a candidate with an ambiguous one', async () => {
    const { analyse, candidateRepository, findLeagueResults } = setup({
      findLeagueResults: leagues,
    });

    candidateRepository.search.mockImplementation(async ({ criteria }) => {
      const evidence = searchEvidence(
        criteria.leagueIds,
        criteria.excludeClubId,
        [POOL[0]],
      );
      const [appearance] = evidence.recentAppearances;

      return {
        ...evidence,
        recentAppearances: [
          appearance,
          {
            ...appearance,
            matchId: 'other',
            clubId: 'c_other',
            clubName: 'Other',
          },
        ],
      };
    });

    const { result } = await analyse(STEPS, draft([proposals[0]]), {
      ...REQUEST,
      recommendationCount: 1,
    });

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(result.recommendations[0]).toMatchObject({
      mostRecentObservedClub: { status: 'ambiguous' },
      competitiveContext: {
        candidateClub: { reason: 'ambiguous_club', club: null },
        sportingBarrier: { status: 'not_assessed' },
      },
    });
    expect(findLeagueResults.mock.calls).toEqual([[HOME_LEAGUE, SEASON]]);
  });

  it('changes nothing else in the result, whatever the standings are', async () => {
    vi.spyOn(Logger.prototype, 'error').mockReturnValue();

    const results = await Promise.all(
      [
        leagues,
        undefined,
        async () => {
          throw new Error('connection refused');
        },
      ].map(async (findLeagueResults) => {
        const { analyse } = setup({ findLeagueResults });

        return (await analyse(STEPS, draft(proposals), request)).result;
      }),
    );
    const [full, none, failed] = results.map((result) => ({
      ...result,
      recommendations: result.recommendations.map(
        ({ competitiveContext: _context, feasibility, ...item }) => {
          // The one feasibility signal that is about the standings.
          const { sporting: _sporting, ...signals } = feasibility!.signals;

          return { ...item, feasibility: { ...feasibility, signals } };
        },
      ),
    }));

    expect(none).toEqual(full);
    expect(failed).toEqual(full);
    expect(
      results[2].recommendations[0].competitiveContext?.targetClub.reason,
    ).toBe('lookup_failed');
  });

  it('reads no standings when there is nothing to recommend', async () => {
    const { analyse, findLeagueResults } = setup({
      findLeagueResults: leagues,
    });

    await analyse(
      STEPS,
      draft([], {
        shortfallReason: 'None fits.',
        missingEvidence: ['Suitable strikers.'],
      }),
    );

    expect(findLeagueResults).not.toHaveBeenCalled();
  });
});

describe('feasibility of recommendations', () => {
  const proposals = [
    proposal('p_archer', 'Alex Archer'),
    proposal('p_brook', 'Ben Brook'),
    proposal('p_cole', 'Carl Cole'),
  ];
  const STEPS = [...CLUB_STEPS, search()];
  const request = { ...REQUEST, recommendationCount: 3 };
  const policy = {
    maxFeePerPlayerGbp: 20_000_000,
    excludedSellingClubIds: ['c_p_archer'],
  };
  const evidence = {
    feeEstimates: [
      feeEstimate({
        recordId: 'fee-brook',
        playerId: 'p_brook',
        minGbp: 30_000_000,
        maxGbp: 40_000_000,
        asOfDate: '2026-11-01',
      }),
    ],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({
      now: new Date('2026-12-01T10:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flags what the policy would exclude without changing selection, ranking or the agent run', async () => {
    const plain = setup();
    const restricted = setup({ evidence });
    const before = await plain.analyse(STEPS, draft(proposals), request);
    const after = await restricted.analyse(STEPS, draft(proposals), {
      ...request,
      recruitmentPolicy: policy,
    });
    const withoutFeasibility = (items: TransferRecommendation[]) =>
      items.map(({ feasibility: _feasibility, ...item }) => item);

    expect(withoutFeasibility(after.result.recommendations)).toEqual(
      withoutFeasibility(before.result.recommendations),
    );
    // Not even the prompt differs: the LLM is told nothing of the policy.
    expect(restricted.requests).toEqual(plain.requests);

    expect(parseTransferAnalysisResult(after.result)).toEqual(after.result);
    expect(after.result.criteria.recruitmentPolicy).toEqual(policy);
    expect(
      after.result.recommendations.map((item) => [
        item.player.playerId,
        item.feasibility?.policy.status,
        item.feasibility?.policy.flags.map((flag) => flag.code),
      ]),
    ).toEqual([
      [
        'p_archer',
        'would_be_excluded',
        ['excluded_selling_club', 'fee_cap_not_checked'],
      ],
      ['p_brook', 'needs_review', ['fee_estimate_above_cap']],
      ['p_cole', 'needs_review', ['fee_cap_not_checked']],
    ]);
  });

  it('says that the summary is no feasibility assessment, and names who would be excluded', async () => {
    const { analyse } = setup({ evidence });
    const { result } = await analyse(STEPS, draft(proposals), {
      ...request,
      recruitmentPolicy: policy,
    });
    const message = (code: string) =>
      result.limitations.find((item) => item.code === code)?.message;

    expect(message('feasibility_assessed_separately')).toContain(
      'are not a feasibility assessment',
    );
    expect(message('feasibility_assessed_separately')).toContain(
      'It would exclude: Alex Archer. It needs review for: Ben Brook, Carl Cole.',
    );
    // No longer true that no valuation data at all is held.
    expect(
      message('no_contract_wage_valuation_or_availability_data'),
    ).toContain('separately recorded sources');
  });

  it('assesses a request without a policy, with everything unknown by default', async () => {
    const { analyse } = setup();
    const { result } = await analyse(STEPS, draft(proposals), request);

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(result.criteria).not.toHaveProperty('recruitmentPolicy');

    for (const { feasibility } of result.recommendations) {
      expect(feasibility).toMatchObject({
        assessedOn: '2026-12-01',
        policy: { status: 'no_policy', flags: [] },
        fee: {
          status: 'unknown',
          reason: 'no_fee_cap_requested',
          estimatedRangeGbp: null,
        },
        signals: {
          rivalry: { status: 'unknown', reason: 'no_evidence' },
          recentTransfer: { status: 'unknown', reason: 'no_evidence' },
          availability: { status: 'unknown', reason: 'no_evidence' },
          reputation: { status: 'unknown', reason: 'no_evidence' },
        },
      });
    }

    expect(
      result.limitations.find(
        (item) =>
          item.code === 'no_contract_wage_valuation_or_availability_data',
      )?.message,
    ).toMatch(/^No contract, wage/);
  });

  it('reads the evidence of all proposed players and clubs in one lookup', async () => {
    const { analyse, findEvidence } = setup();

    await analyse(STEPS, draft(proposals), request);

    expect(findEvidence.mock.calls).toEqual([
      [
        {
          playerIds: ['p_archer', 'p_brook', 'p_cole'],
          clubIds: [HOME, 'c_p_archer', 'c_p_brook', 'c_p_cole'],
        },
      ],
    ]);
  });

  it('completes with a technical gap when the evidence cannot be read', async () => {
    vi.spyOn(Logger.prototype, 'error').mockReturnValue();

    const { analyse } = setup({
      findEvidence: async () => {
        throw new Error('disk failure');
      },
    });
    const { result } = await analyse(STEPS, draft(proposals), {
      ...request,
      recruitmentPolicy: policy,
    });

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(result.recommendations[0].feasibility).toMatchObject({
      // The exclusion needs no recorded evidence.
      policy: { status: 'would_be_excluded' },
      fee: { status: 'unknown', reason: 'lookup_failed' },
      signals: { availability: { reason: 'lookup_failed' } },
    });
    expect(JSON.stringify(result)).not.toContain('disk failure');
  });

  it('reads no evidence when nothing is proposed', async () => {
    const { analyse, findEvidence } = setup();
    const { result } = await analyse(
      STEPS,
      draft([], {
        shortfallReason: 'None fits.',
        missingEvidence: ['Suitable strikers.'],
      }),
      { ...request, recruitmentPolicy: policy },
    );

    expect(findEvidence).not.toHaveBeenCalled();
    expect(result.limitations.map((item) => item.code)).not.toContain(
      'feasibility_assessed_separately',
    );
  });
});

describe('transfer analysis execution limits', () => {
  it('budgets the tool calls the iterations allow', () => {
    expect(toolCallBudget(DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS)).toBe(23);
    expect(toolCallBudget({ maxIterations: 16, maxToolCalls: 40 })).toBe(15);
  });

  it('rejects limits that are not positive integers', () => {
    expect(() =>
      validateExecutionLimits({
        ...DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
        timeoutMs: 0,
      }),
    ).toThrow(/timeoutMs/);
  });

  it('keeps the run and a safety margin within the processing lease', () => {
    const limits = DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS;

    expect(() => validateExecutionLimits(limits)).not.toThrow();
    expect(
      limits.timeoutMs + TRANSFER_ANALYSIS_LEASE_MARGIN_MS,
    ).toBeLessThanOrEqual(AGENT_RUN_PROCESSING_LEASE_MS);
    expect(() =>
      validateExecutionLimits({
        ...limits,
        timeoutMs: AGENT_RUN_PROCESSING_LEASE_MS,
      }),
    ).toThrow(/processing lease/);
  });

  it('rejects a per-call timeout longer than the whole run', () => {
    expect(() =>
      validateExecutionLimits({
        ...DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
        llmCallTimeoutMs: 300_000,
      }),
    ).toThrow(/llmCallTimeoutMs/);
  });

  it('refuses unsafe limits when the service is constructed', () => {
    expect(
      () =>
        new TransferAnalysisService(
          { run: vi.fn() },
          new SuitabilityScoringService(),
          { gather: vi.fn() },
          new CompetitiveContextAssessmentService(),
          { gather: vi.fn() },
          { assess: vi.fn() },
          { ...DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS, timeoutMs: 600_000 },
        ),
    ).toThrow(/processing lease/);
  });
});

// --- Helpers -------------------------------------------------------------------

async function searchCandidate(playerId: string) {
  const service = new TransferCandidateService({
    search: async () => searchEvidence(['l_1', 'l_2'], HOME, POOL),
  } as unknown as TransferCandidateRepository);
  const { candidates } = await service.searchCandidates({
    season: SEASON,
    leagueIds: ['l_1', 'l_2'],
    excludeClubId: HOME,
    positions: ['striker'],
    minMinutes: 90,
  });

  return candidates.find((item) => item.playerId === playerId)!;
}

function statistic(
  recommendation: { statistics: { metric: string; value: number | null }[] },
  metric: string,
) {
  return recommendation.statistics.find((item) => item.metric === metric)
    ?.value;
}
