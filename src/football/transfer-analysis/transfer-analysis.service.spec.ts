import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentLlmRequest,
  AgentLlmResponse,
} from '../../agent/agent-llm.service.js';
import { AgentOrchestrationService } from '../../agent/agent-orchestration.service.js';
import { AgentToolRegistry } from '../../agent/agent-tool-registry.service.js';
import { CLUB_ANALYSIS_TOOLS } from '../../agent/agent-tool-sets.js';
import { PlayerStatisticsTool } from '../../agent/tools/football/player-statistics.tool.js';
import { SquadAnalysisTool } from '../../agent/tools/football/squad-analysis.tool.js';
import { TeamTacticalProfileTool } from '../../agent/tools/football/team-tactical-profile.tool.js';
import { TransferCandidateSearchTool } from '../../agent/tools/football/transfer-candidate-search.tool.js';
import type { AgentEvent } from '../../agent/types/agent-event.type.js';
import type { TransferCandidateCriteria } from '../recruitment/transfer-candidate.dto.js';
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
import {
  availabilityReport,
  completedTransfer,
  dateOfBirth,
  feeEstimate,
  recruitmentProfile,
  rivalry,
  withheldTransfer,
} from '../../../test/support/recruitment-evidence.fixtures.js';
import { LeagueStandingsEvidenceService } from './competitive-context/league-standings-evidence.service.js';
import { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import { DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS } from './feasibility/transfer-feasibility.thresholds.js';
import type { ClubRecruitmentProfile } from './recruitment-preference/club-recruitment-profile.js';
import {
  ConfiguredClubRecruitmentProfileSource,
  type ClubRecruitmentProfileSource,
} from './recruitment-preference/club-recruitment-profile.source.js';
import {
  ApiFootballRecruitmentEvidenceSource,
  STORED_TRANSFERS_SQL,
} from './recruitment-evidence/api-football-recruitment-evidence.source.js';
import { ConfiguredRecruitmentEvidenceSource } from './recruitment-evidence/configured-recruitment-evidence.source.js';
import { RecruitmentEvidenceService } from './recruitment-evidence/recruitment-evidence.service.js';
import type { WithheldTransfer } from './recruitment-evidence/recruitment-evidence.types.js';
import type { RecruitmentEvidenceSource } from './recruitment-evidence/recruitment-evidence.source.js';
import {
  noRecruitmentEvidence,
  type CompletedTransfer,
  type RecruitmentEvidenceRecords,
} from './recruitment-evidence/recruitment-evidence.types.js';
import type { ReportFacts } from './narrative/recommendation-facts.js';
import { RecommendationNarrativeService } from './narrative/recommendation-narrative.service.js';
import type { NarrativeDraft } from './narrative/recommendation-narrative.validation.js';
import {
  SuitabilityScoringService,
  type CandidateSuitability,
} from './scoring/suitability-scoring.service.js';
import { RecruitmentPoolService } from './selection/recruitment-pool.service.js';
import type {
  DraftSquadNeed,
  EvidenceReference,
  TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import { TRANSFER_ANALYSIS_DRAFT_SCHEMA } from './transfer-analysis-draft.schema.js';
import { InvalidTransferAnalysisDraftError } from './transfer-analysis-draft.validation.js';
import type {
  TransferAnalysisRequest,
  TransferAnalysisResult,
} from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';
import { AGENT_RUN_PROCESSING_LEASE_MS } from '../../agent/runs/agent-run.lease.js';
import {
  DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS,
  TRANSFER_ANALYSIS_LEASE_MARGIN_MS,
  toolCallBudget,
  validateExecutionLimits,
  type TransferAnalysisExecutionLimits,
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
  /** Of each start, where they differ. */
  positionIds?: number[];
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

const POSITION_IDS: Partial<Record<string, number>> = {
  striker: 104,
  centre_back: 33,
};

/** Selects, orders and limits as the real query does. */
function searchEvidence(
  {
    leagueIds,
    excludeClubId,
    positions,
    minMinutes,
    sort,
    limit,
  }: TransferCandidateCriteria,
  everyone: PoolPlayer[],
): CandidateSearchEvidence {
  const leagues = leagueIds ?? ['l_1', 'l_2'];
  const [metric] = sort.metric.split('.');
  const value = (item: PoolPlayer) =>
    metric === 'minutesPlayed' ? item.matches * 90 : (item.rates[metric] ?? 1);
  const eligible = everyone
    .filter(
      (item) =>
        item.matches * 90 >= minMinutes &&
        (leagueIds === null || leagueIds.includes(item.leagueId)) &&
        (positions ?? ['striker']).some((position) =>
          (item.positionIds ?? [item.positionId]).includes(
            POSITION_IDS[position]!,
          ),
        ),
    )
    .toSorted(
      (a, b) =>
        value(b) - value(a) ||
        b.matches - a.matches ||
        (a.playerId < b.playerId ? -1 : 1),
    );
  const pool = eligible.slice(0, limit);

  return {
    search: {
      totalEligible: eligible.length,
      excludedByClub: 0,
      excludedWithAmbiguousClubEvidence: 0,
      playersInScope: 200,
      candidates: pool.map((item, index) => ({
        rank: index + 1,
        playerId: item.playerId,
        name: item.name,
        imageUrl: IMAGE,
        sortValue: value(item),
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
        positionId: item.positionIds?.[i] ?? item.positionId,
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

function need(
  position: DraftSquadNeed['position'],
  overrides: Partial<DraftSquadNeed> = {},
): DraftSquadNeed {
  return {
    position,
    priority: 'high',
    rationale: 'Few players started here.',
    roleDescription: 'Leads the line.',
    evidence: [
      { kind: 'position_usage', position },
      {
        kind: 'team_metric',
        metric: 'creation.chancesCreated',
        measure: 'per_match',
      },
    ],
    ...overrides,
  };
}

function draft(
  squadNeeds: DraftSquadNeed[] = [need('striker')],
  overrides: Partial<TransferAnalysisDraft> = {},
): TransferAnalysisDraft {
  return {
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
    squadNeeds,
    missingEvidence: [],
    ...overrides,
  };
}

function setup(
  options: {
    pool?: PoolPlayer[];
    structuredOutput?: boolean;
    promptCaching?: boolean;
    poolLimit?: number;
    /** The LLM's answer in the explanation phase, which is off without. */
    narrative?: (request: AgentLlmRequest) => string;
    limits?: Partial<TransferAnalysisExecutionLimits>;
    findLeagueResults?: LeagueResultsReadRepository['findLeagueResults'];
    evidence?: Partial<RecruitmentEvidenceRecords>;
    findEvidence?: RecruitmentEvidenceSource['findEvidence'];
    /** No club has a recruitment profile unless a test configures one. */
    profiles?: ClubRecruitmentProfile[];
    findProfile?: ClubRecruitmentProfileSource['findProfile'];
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
      searchEvidence(criteria, options.pool ?? POOL),
    ),
  };
  const candidates = new TransferCandidateService(
    candidateRepository as unknown as TransferCandidateRepository,
  );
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
    // Registered, as in the application, but not for this workflow.
    new TransferCandidateSearchTool(candidates),
  ]);
  const requests: AgentLlmRequest[] = [];
  let script: Step[] = [];
  const complete = vi.fn(
    async (request: AgentLlmRequest): Promise<AgentLlmResponse> => {
      requests.push({
        ...request,
        messages: structuredClone(request.messages),
      });
      const step =
        request.tools.length === 0
          ? options.narrative?.(request)
          : script.shift();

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
    {
      unknownIds: async (clubIds) =>
        clubIds.filter((clubId) => clubId.startsWith('c_unknown')),
    },
    new RecruitmentPoolService(candidates, options.poolLimit ?? 50),
    scoring,
    new LeagueStandingsEvidenceService(
      new ClubCompetitiveContextService({
        findLeagueResults,
      } as unknown as LeagueResultsReadRepository),
    ),
    new CompetitiveContextAssessmentService(),
    new RecruitmentEvidenceService({ findEvidence }),
    new TransferFeasibilityService(DEFAULT_TRANSFER_FEASIBILITY_THRESHOLDS),
    options.findProfile
      ? { findProfile: options.findProfile }
      : new ConfiguredClubRecruitmentProfileSource(options.profiles),
    new RecommendationNarrativeService(agent, options.narrative !== undefined),
    { ...DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS, ...options.limits },
    options.structuredOutput,
    options.promptCaching,
  );

  /** Every event so far, also of an analysis that failed. */
  const seen: AgentEvent[] = [];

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
      seen.push(event);
    });

    return { ...output, events };
  }

  return {
    analyse,
    service,
    seen,
    load: (steps: Step[]) => {
      script = steps;
    },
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

const ids = (result: TransferAnalysisResult) =>
  result.recommendations.map((item) => item.player.playerId);
const codes = (result: TransferAnalysisResult) =>
  result.shortfall?.causes?.map((cause) => cause.code);

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('club analysis phase', () => {
  it('rejects an invalid request before running the agent', async () => {
    const { analyse, run } = setup();

    await expect(
      analyse(CLUB_STEPS, draft(), { ...REQUEST, recommendationCount: 0 }),
    ).rejects.toBeInstanceOf(InvalidTransferAnalysisRequestError);
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects excluded clubs that are not in the local catalogue, by name of the field', async () => {
    const { analyse, run } = setup();
    const error = await analyse(CLUB_STEPS, draft(), {
      ...REQUEST,
      recruitmentPolicy: {
        excludedSellingClubIds: ['c_p_archer', 'c_unknown_1', 'c_unknown_2'],
      },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InvalidTransferAnalysisRequestError);
    expect((error as InvalidTransferAnalysisRequestError).issues).toEqual([
      'request.recruitmentPolicy.excludedSellingClubIds has clubs that are not in the local club data: c_unknown_1, c_unknown_2',
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it('gives the agent club tools only, and nothing about candidates or policy', async () => {
    const { analyse, run, requests } = setup();

    await analyse(CLUB_STEPS, draft(), {
      ...REQUEST,
      recruitmentPolicy: {
        maxFeePerPlayerGbp: 12_345_678,
        excludedSellingClubIds: ['c_p_archer'],
      },
    });

    const [options] = run.mock.calls[0];

    expect(options.allowedTools).toBe(CLUB_ANALYSIS_TOOLS);
    expect(options).toMatchObject({
      maxIterations: 16,
      maxToolCalls: 15,
      llmCallTimeoutMs: 120_000,
    });
    // The rest of the deadline is kept for the phases that follow.
    expect(options.timeoutMs).toBeLessThanOrEqual(150_000);
    expect(JSON.parse(options.userPrompt.split('\n\n')[0].slice(10))).toEqual({
      clubId: HOME,
      season: SEASON,
      leagueId: HOME_LEAGUE,
      positions: ['striker'],
    });

    for (const request of requests) {
      expect(request.tools.map((tool) => tool.name)).not.toContain(
        'search_transfer_candidates',
      );
      expect(request.outputSchema).toBe(TRANSFER_ANALYSIS_DRAFT_SCHEMA);
      expect(request.promptCaching).toBe(TRANSFER_ANALYSIS_PROMPT_CACHE);
    }

    // Nobody in the pool, and no part of the policy, ever reaches the LLM.
    const sent = JSON.stringify(requests);

    for (const item of POOL.filter(({ playerId }) => playerId !== 'p_former')) {
      expect(sent).not.toContain(item.playerId);
      expect(sent).not.toContain(item.name);
    }

    expect(sent).not.toContain('12345678');
  });

  it('refuses a candidate search the agent tries anyway', async () => {
    const { analyse, candidateRepository } = setup();
    const { events } = await analyse(
      [
        ...CLUB_STEPS,
        {
          tool: 'search_transfer_candidates',
          input: { season: SEASON, minMinutes: 0 },
        },
      ],
      draft(),
    );

    expect(events.filter((event) => event.type === 'tool_failed')).toHaveLength(
      1,
    );
    // The application's own search only.
    expect(
      candidateRepository.search.mock.calls.map(
        ([{ criteria }]) => criteria.excludeClubId,
      ),
    ).toEqual([HOME]);
  });

  it('leaves out structured output and caching when they are turned off', async () => {
    const { analyse, requests } = setup({
      structuredOutput: false,
      promptCaching: false,
    });

    await analyse(CLUB_STEPS, draft());

    for (const request of requests) {
      expect(request).not.toHaveProperty('outputSchema');
      expect(request).not.toHaveProperty('promptCaching');
    }
  });

  it.each([
    ['prose', 'Here is my analysis: strikers.'],
    ['proposed candidates', { ...draft(), candidates: [] }],
    ['a summary', { ...draft(), executiveSummary: 'Sign Alex Archer.' }],
  ])('rejects %s without repairing it', async (_label, output) => {
    const { analyse, complete, candidateRepository } = setup();

    await expect(
      analyse(
        CLUB_STEPS,
        typeof output === 'string' ? output : JSON.stringify(output),
      ),
    ).rejects.toBeInstanceOf(InvalidTransferAnalysisDraftError);
    expect(complete).toHaveBeenCalledTimes(3);
    expect(candidateRepository.search).not.toHaveBeenCalled();
  });

  it.each([
    ['club', tactical({ clubId: 'c_other' })],
    ['league', tactical({ leagueId: 'l_other' })],
    ['season', tactical({ season: '2025/2026' })],
  ])('ignores a tactical profile of another %s', async (_scope, step) => {
    const { analyse } = setup();
    const error = await failure(analyse([step, squad()], draft()));

    expect(error.code).toBe('unverifiable_output');
    expect(error.issues[0]).toMatch(/get_team_tactical_profile/);
  });

  it.each([
    [
      'only unreported values',
      { kind: 'team_metric', metric: 'creation.sca', measure: 'total' },
      /no reported value/,
    ],
    [
      'a formation never used',
      { kind: 'formation', formation: '3-5-2' },
      /was not observed/,
    ],
    [
      'statistics never retrieved',
      { kind: 'player_metric', playerId: 'p_own', metric: 'goals.per90' },
      /not retrieved/,
    ],
    [
      "a player outside the club's squad",
      { kind: 'player_metric', playerId: 'p_archer', metric: 'minutesPlayed' },
      /not in the club's observed squad/,
    ],
  ] as [string, EvidenceReference, RegExp][])(
    'searches for no role that rests on %s',
    async (_label, evidence, issue) => {
      const { analyse, candidateRepository } = setup();
      const error = await failure(
        analyse(CLUB_STEPS, draft([need('striker', { evidence: [evidence] })])),
      );

      expect(error.code).toBe('unverifiable_output');
      expect(error.issues[0]).toMatch(issue);
      expect(candidateRepository.search).not.toHaveBeenCalled();
    },
  );

  it('fails, rather than reporting no need, when a tool failed', async () => {
    const { analyse, playerRepository } = setup();

    playerRepository.aggregate.mockRejectedValue(new Error('refused'));

    const error = await failure(
      analyse(
        [...CLUB_STEPS, ownPlayer('p_own')],
        draft([], { missingEvidence: ['Player statistics.'] }),
      ),
    );

    expect(error).toMatchObject({
      code: 'tool_failure',
      issues: ['get_player_statistics failed'],
    });
  });

  it('reports an unknown club without searching for anybody', async () => {
    const { analyse, candidateRepository, findEvidence, findLeagueResults } =
      setup();
    const { result } = await analyse(
      [tactical({ clubId: 'c_unknown' })],
      draft([], {
        tacticalAssessment: {
          status: 'insufficient_evidence',
          summary: 'No matches.',
          characteristics: [],
          limitations: [],
        },
        missingEvidence: ['Matches of the club.'],
      }),
      { ...REQUEST, clubId: 'c_unknown' },
    );

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(result).toMatchObject({
      outcome: 'insufficient_evidence',
      missingEvidence: ['Matches of the club.'],
      recruitment: { roles: [], pool: { distinctPlayers: 0 } },
    });
    expect(codes(result)).toEqual(['no_club_evidence']);
    expect(candidateRepository.search).not.toHaveBeenCalled();
    expect(findEvidence).not.toHaveBeenCalled();
    expect(findLeagueResults).not.toHaveBeenCalled();
  });

  it('reports a club without an identified need', async () => {
    const { analyse } = setup();
    const { result } = await analyse(
      CLUB_STEPS,
      draft([], { missingEvidence: ['More matches of the club.'] }),
    );

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(codes(result)).toEqual(['no_identified_need']);
  });
});

describe('candidate selection phase', () => {
  it('builds a valid report from the original service results', async () => {
    const { analyse } = setup();
    const { result } = await analyse(CLUB_STEPS, draft());

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(result.outcome).toBe('recommendations');
    expect(result.shortfall).toBeNull();
    expect(ids(result)).toEqual(['p_archer', 'p_tie_a']);

    const [archer] = result.recommendations;

    expect(archer).toMatchObject({
      rank: 1,
      mostRecentObservedClub: {
        club: { clubId: 'c_p_archer', name: 'Club c_p_archer' },
        lastAppearanceDate: '2026-08-27',
      },
      league: { leagueId: 'l_1', name: 'League l_1' },
      role: { position: 'striker', description: 'Leads the line.' },
      ranking: {
        policyId: 'recruitment_priority_tiers',
        policyVersion: '1.2.0',
        tier: 'no_identified_barrier',
      },
    });
    // The scorer's own statistics, unrounded.
    expect(
      archer.statistics.find((item) => item.metric === 'expectedGoals.per90')
        ?.value,
    ).toBe(XG_ARCHER);
    expect(archer.suitability).toMatchObject({
      profileId: 'striker',
      profileVersion: '0.1.0',
    });
    expect(archer.suitability.breakdown).toHaveLength(7);

    // 7 strikers: one of the club's own, one with too few matches.
    expect(result.recruitment).toMatchObject({
      budgetEnforcement: null,
      poolLimitPerRole: 50,
      minMinutes: 180,
      roles: [
        {
          position: 'striker',
          status: 'searched',
          searchedBy: ['minutesPlayed'],
          eligiblePlayers: 7,
          pooledPlayers: 7,
          truncated: false,
          scoredPlayers: 5,
        },
      ],
      pool: {
        distinctPlayers: 7,
        observedInOwnSquad: 1,
        unscorable: 1,
        scored: 5,
        excludedAlreadyAtClub: 0,
        excludedOnLoanFromClub: 0,
        ranked: 5,
        tiers: {
          no_identified_barrier: 5,
          needs_review: 0,
          documented_adverse_signals: 0,
        },
      },
    });
    expect(result.dataCoverage).toMatchObject({
      recruitmentMatches: 80,
      candidatesConsidered: 7,
    });
    expect(result.limitations.map((item) => item.code)).not.toContain(
      'candidate_pool_truncated',
    );
  });

  it('searches with the requested scope, whatever the agent did', async () => {
    const { analyse, candidateRepository } = setup();

    await analyse(CLUB_STEPS, draft(), {
      ...REQUEST,
      recruitmentLeagueIds: ['l_2'],
    });

    expect(candidateRepository.search.mock.calls[0][0].criteria).toMatchObject({
      season: SEASON,
      leagueIds: ['l_2'],
      positions: ['striker'],
      excludeClubId: HOME,
      minMinutes: 180,
      limit: 50,
    });
  });

  it("never recommends a player observed in the recruiting club's squad", async () => {
    const { analyse } = setup();
    const { result } = await analyse(CLUB_STEPS, draft(), {
      ...REQUEST,
      recommendationCount: 10,
    });

    expect(ids(result)).not.toContain('p_former');
    expect(ids(result)).not.toContain('p_ennis');
    expect(ids(result)).toHaveLength(5);
  });

  it('breaks ties by player id, whatever order the search returned', async () => {
    const orders = [POOL, POOL.toReversed()];
    const results = await Promise.all(
      orders.map(async (pool) => {
        const { analyse } = setup({ pool });

        return (
          await analyse(CLUB_STEPS, draft(), {
            ...REQUEST,
            recommendationCount: 5,
          })
        ).result;
      }),
    );

    for (const result of results) {
      expect(ids(result)).toEqual([
        'p_archer',
        'p_tie_a',
        'p_tie_b',
        'p_brook',
        'p_cole',
      ]);
    }

    const [, tieA, tieB] = results[0].recommendations;

    expect(tieA.suitability.score).toBe(tieB.suitability.score);
  });

  it('recommends a high scorer beyond the most used players of a full pool', async () => {
    // The best striker has the fewest minutes of 60 eligible ones, so neither
    // a shortlist by minutes nor one the LLM made from it would show them.
    const crowd = Array.from({ length: 60 }, (_, i) =>
      player(`p_${String(i).padStart(3, '0')}`, `Crowd Player${i}`, {
        matches: 12,
        rates: { expectedGoals: 0.2, goals: 0.2 },
      }),
    );
    const hidden = player('p_hidden', 'Hidden Gem', {
      matches: 4,
      rates: { expectedGoals: 0.7, goals: 0.8, duelsWon: 9 },
    });
    const { analyse, candidateRepository } = setup({
      pool: [...crowd, hidden],
    });
    const { result } = await analyse(CLUB_STEPS, draft());

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(ids(result)[0]).toBe('p_hidden');
    expect(candidateRepository.search).toHaveBeenCalledTimes(3);

    // And the report says how far the pool reached.
    expect(result.recruitment?.roles[0]).toMatchObject({
      searchedBy: ['minutesPlayed', 'expectedGoals.per90', 'goals.per90'],
      eligiblePlayers: 61,
      pooledPlayers: 50,
      truncated: true,
    });
    expect(result.recruitment?.scope).toMatch(
      /not every player.*a higher-scoring player may be outside them/,
    );
    expect(
      result.limitations.find(
        (item) => item.code === 'candidate_pool_truncated',
      )?.message,
    ).toContain('50 of 61 eligible players were considered for striker.');
  });

  it('keeps to a configured smaller pool', async () => {
    const { analyse } = setup({ poolLimit: 3 });
    const { result } = await analyse(CLUB_STEPS, draft());

    expect(result.recruitment).toMatchObject({
      poolLimitPerRole: 3,
      roles: [{ pooledPlayers: 3, truncated: true }],
      pool: { distinctPlayers: 3 },
    });
  });

  it('scores a player for each role, and lists them once for the best', async () => {
    const versatile = player('p_multi', 'Milo Multi', {
      positionIds: [33, 33, 33, 33, 33, 33, 104, 104, 104, 104],
      rates: { expectedGoals: 0.6, goals: 0.7, duelsWon: 8, aerialsWon: 3 },
    });
    const { analyse, scoring } = setup({ pool: [...POOL, versatile] });
    const score = vi.spyOn(scoring, 'score');
    const { result } = await analyse(
      CLUB_STEPS,
      draft([need('centre_back'), need('striker')]),
      { ...REQUEST, positions: null, recommendationCount: 10 },
    );
    const scores = new Map(
      score.mock.calls
        .map(([input], index) => ({
          input,
          outcome: score.mock.results[index].value as CandidateSuitability,
        }))
        .filter(
          ({ input }) =>
            (input as unknown as { playerId: string }).playerId === 'p_multi',
        )
        .map(({ input, outcome }) => [
          input.role,
          outcome.status === 'scored' ? outcome.suitability.score : null,
        ]),
    );
    const listed = result.recommendations.filter(
      (item) => item.player.playerId === 'p_multi',
    );

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect([...scores.keys()].toSorted()).toEqual(['centre_back', 'striker']);
    expect(listed).toHaveLength(1);
    expect(listed[0].suitability.score).toBe(
      Math.max(...[...scores.values()].map((value) => value!)),
    );
    expect(scores.get(listed[0].role.position)).toBe(
      listed[0].suitability.score,
    );
    // Found by both searches, counted once. One list across both roles.
    expect(result.recruitment?.pool.distinctPlayers).toBe(9);
    expect(
      new Set(result.recommendations.map((item) => item.role.position)),
    ).toEqual(new Set(['centre_back', 'striker']));
  });

  it('reports a goalkeeper need as one that cannot be scored', async () => {
    const { analyse, candidateRepository } = setup();
    const { result } = await analyse(
      CLUB_STEPS,
      draft([need('goalkeeper', { evidence: draft().squadNeeds[0].evidence })]),
      { ...REQUEST, positions: null },
    );

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(candidateRepository.search).not.toHaveBeenCalled();
    expect(codes(result)).toEqual(['unsupported_position']);
    expect(result.recruitment?.roles).toEqual([
      expect.objectContaining({
        position: 'goalkeeper',
        status: 'unsupported',
        reason: expect.stringContaining('goalkeep'),
      }),
    ]);
  });

  it('returns fewer players rather than padding the list', async () => {
    const { analyse } = setup({ pool: [POOL[0], POOL[4]] });
    const { result } = await analyse(CLUB_STEPS, draft(), {
      ...REQUEST,
      recommendationCount: 3,
    });

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(ids(result)).toEqual(['p_archer']);
    expect(result.shortfall).toMatchObject({ requested: 3, provided: 1 });
    expect(codes(result)).toEqual([
      'few_candidates_found',
      'insufficient_football_evidence',
    ]);
    expect(result.missingEvidence.join(' ')).toContain('suitability score');
  });

  it('fails when the data changes between searches', async () => {
    const { analyse, candidateRepository } = setup({ poolLimit: 3 });
    const original = candidateRepository.search.getMockImplementation()!;
    let calls = 0;

    candidateRepository.search.mockImplementation(async (input) => {
      const evidence = await original(input);

      return calls++ === 0
        ? evidence
        : {
            ...evidence,
            leagueCoverage: evidence.leagueCoverage.map((league) => ({
              ...league,
              matches: league.matches + 1,
            })),
          };
    });

    const error = await failure(analyse(CLUB_STEPS, draft()));

    expect(error.code).toBe('inconsistent_evidence');
  });
});

describe('assessment of the full pool', () => {
  const request = { ...REQUEST, recommendationCount: 1 };

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-01T10:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads all standings and evidence once, for everybody who may be ranked', async () => {
    const { analyse, findEvidence, findLeagueResults } = setup();
    const { result } = await analyse(CLUB_STEPS, draft(), request);

    expect(result.recommendations).toHaveLength(1);
    expect(findEvidence).toHaveBeenCalledTimes(1);
    expect(findEvidence.mock.calls[0][0].playerIds.toSorted()).toEqual([
      'p_archer',
      'p_brook',
      'p_cole',
      'p_tie_a',
      'p_tie_b',
    ]);
    expect(findLeagueResults.mock.calls.toSorted()).toEqual([
      ['l_1', SEASON],
      ['l_2', SEASON],
      [HOME_LEAGUE, SEASON],
    ]);
  });

  it('ranks a documented adverse signal below lower scores, leaving the score alone', async () => {
    const plain = await setup().analyse(CLUB_STEPS, draft(), {
      ...request,
      recommendationCount: 5,
    });
    const { result } = await setup({
      evidence: {
        rivalries: [rivalry({ clubIds: [HOME, 'c_p_archer'] })],
        completedTransfers: [completedTransfer({ playerId: 'p_tie_a' })],
        availabilityReports: [
          availabilityReport({
            playerId: 'p_tie_b',
            availability: 'reported_unavailable',
          }),
        ],
      },
    }).analyse(CLUB_STEPS, draft(), { ...request, recommendationCount: 5 });
    const scoresOf = (value: TransferAnalysisResult) =>
      new Map(
        value.recommendations.map((item) => [
          item.player.playerId,
          item.suitability,
        ]),
      );

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(ids(result)).toEqual([
      'p_brook',
      'p_cole',
      'p_archer',
      'p_tie_a',
      'p_tie_b',
    ]);
    expect(
      result.recommendations.map((item) => item.ranking?.reasons[0].code),
    ).toEqual([
      'no_adverse_signal_identified',
      'no_adverse_signal_identified',
      'documented_rivalry',
      'recent_transfer',
      'reported_unavailable',
    ]);
    expect(scoresOf(result)).toEqual(scoresOf(plain.result));
  });

  it('ranks a material sporting step down last', async () => {
    const { analyse } = setup({
      pool: POOL.map((item) => ({ ...item, leagueId: HOME_LEAGUE })),
      findLeagueResults: async () =>
        storedLeague(HOME_LEAGUE, { [HOME]: 'WLLLL', c_p_archer: 'WWWWW' }),
    });
    const { result } = await analyse(CLUB_STEPS, draft(), {
      ...request,
      recruitmentLeagueIds: [HOME_LEAGUE],
      recommendationCount: 5,
    });

    expect(ids(result).at(-1)).toBe('p_archer');
    expect(result.recommendations.at(-1)?.ranking).toMatchObject({
      tier: 'documented_adverse_signals',
      reasons: [{ code: 'material_sporting_step_down' }],
    });
  });

  it('always leaves out a player last observed at an excluded club', async () => {
    const { analyse } = setup();
    const { result } = await analyse(CLUB_STEPS, draft(), {
      ...request,
      recruitmentPolicy: { excludedSellingClubIds: ['c_p_archer'] },
    });

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(ids(result)).toEqual(['p_tie_a']);
    expect(result.recruitment).toMatchObject({
      budgetEnforcement: null,
      pool: { scored: 5, excludedSellingClub: 1, ranked: 4 },
    });
    expect(JSON.stringify(result.recommendations)).not.toContain('p_archer');
  });

  describe('with a maximum fee', () => {
    const evidence = {
      feeEstimates: [
        // Archer wholly above, Brook within, Cole overlapping; twins unknown.
        ['p_archer', 30_000_000, 40_000_000],
        ['p_brook', 5_000_000, 10_000_000],
        ['p_cole', 15_000_000, 25_000_000],
      ].map(([playerId, minGbp, maxGbp]) =>
        feeEstimate({
          recordId: `fee-${playerId}`,
          playerId: playerId as string,
          minGbp: minGbp as number,
          maxGbp: maxGbp as number,
        }),
      ),
    };
    const capped = (
      budgetEnforcement?: 'advisory' | 'strict',
    ): TransferAnalysisRequest => ({
      ...request,
      recommendationCount: 5,
      recruitmentPolicy: {
        maxFeePerPlayerGbp: 20_000_000,
        ...(budgetEnforcement && { budgetEnforcement }),
      },
    });

    it.each([undefined, 'advisory' as const])(
      'orders by the estimates and excludes nobody when enforcement is %s',
      async (mode) => {
        const { result } = await setup({ evidence }).analyse(
          CLUB_STEPS,
          draft(),
          capped(mode),
        );

        expect(parseTransferAnalysisResult(result)).toEqual(result);
        expect(
          result.recommendations.map((item) => [
            item.player.playerId,
            item.ranking?.tier,
            item.ranking?.reasons.map((reason) => reason.code),
          ]),
        ).toEqual([
          [
            'p_brook',
            'no_identified_barrier',
            ['no_adverse_signal_identified', 'fee_estimate_within_cap'],
          ],
          [
            'p_tie_a',
            'needs_review',
            ['fee_unknown', 'no_adverse_signal_identified'],
          ],
          [
            'p_tie_b',
            'needs_review',
            ['fee_unknown', 'no_adverse_signal_identified'],
          ],
          [
            'p_cole',
            'needs_review',
            ['fee_estimate_overlaps_cap', 'no_adverse_signal_identified'],
          ],
          [
            'p_archer',
            'documented_adverse_signals',
            ['fee_estimate_above_cap'],
          ],
        ]);
        expect(result.recruitment?.budgetEnforcement).toBe('advisory');
        // The same criteria as were stored before enforcement existed.
        expect(result.criteria.recruitmentPolicy).toEqual({
          maxFeePerPlayerGbp: 20_000_000,
          excludedSellingClubIds: [],
        });
      },
    );

    it('excludes only the estimate wholly above the cap when strict', async () => {
      const { result } = await setup({ evidence }).analyse(
        CLUB_STEPS,
        draft(),
        capped('strict'),
      );

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(ids(result)).toEqual(['p_brook', 'p_tie_a', 'p_tie_b', 'p_cole']);
      expect(result.recruitment).toMatchObject({
        budgetEnforcement: 'strict',
        pool: { excludedAboveFeeCap: 1, ranked: 4 },
      });
      expect(codes(result)).toContain('policy_exclusion');
    });

    it.each([
      ['conflicting', { source: 'Other Source', minGbp: 60e6, maxGbp: 70e6 }],
      ['stale', null],
    ])('does not exclude on %s estimates when strict', async (label, other) => {
      const archer = feeEstimate({
        playerId: 'p_archer',
        minGbp: 30e6,
        maxGbp: 40e6,
        ...(label === 'stale' && { asOfDate: '2020-01-01' }),
      });
      const { result } = await setup({
        evidence: {
          feeEstimates: [
            archer,
            ...(other
              ? [feeEstimate({ ...archer, ...other, recordId: 'fee-2' })]
              : []),
          ],
        },
      }).analyse(CLUB_STEPS, draft(), capped('strict'));

      expect(ids(result)).toContain('p_archer');
      expect(result.recruitment?.pool.excludedAboveFeeCap).toBe(0);
    });

    it('does not report a policy exclusion as missing football evidence', async () => {
      const { result } = await setup({
        pool: [POOL[0]],
        evidence,
      }).analyse(CLUB_STEPS, draft(), {
        ...capped('strict'),
        recommendationCount: 1,
      });

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(result).toMatchObject({
        outcome: 'insufficient_evidence',
        missingEvidence: [],
        shortfall: { requested: 1, provided: 0 },
      });
      expect(codes(result)).toEqual(['policy_exclusion']);
      expect(result.executiveSummary).toContain('excluded by policy');
    });
  });

  it('completes when the evidence cannot be read, without counting it against anybody', async () => {
    vi.spyOn(Logger.prototype, 'error').mockReturnValue();

    const fail = async () => {
      throw new Error('disk failure');
    };
    const { result } = await setup({
      findEvidence: fail,
      findLeagueResults: fail,
    }).analyse(CLUB_STEPS, draft(), {
      ...request,
      recruitmentPolicy: { excludedSellingClubIds: ['c_p_archer'] },
    });

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    // The exclusion needs no recorded evidence.
    expect(ids(result)).toEqual(['p_tie_a']);
    expect(result.recommendations[0]).toMatchObject({
      ranking: { tier: 'no_identified_barrier' },
      feasibility: { signals: { rivalry: { reason: 'lookup_failed' } } },
    });
    expect(JSON.stringify(result)).not.toContain('disk failure');
  });
});

describe('recent transfers in the ranking', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-01T10:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['on the last day of the window', '2025-12-01', 'recent_transfer', 5],
    ['a day before it', '2025-11-30', 'no_adverse_signal_identified', 1],
  ])(
    'ranks the best player with a move %s',
    async (_label, completedDate, reason, rank) => {
      const { result } = await setup({
        evidence: {
          completedTransfers: [
            completedTransfer({ playerId: 'p_archer', completedDate }),
          ],
        },
      }).analyse(CLUB_STEPS, draft(), { ...REQUEST, recommendationCount: 5 });
      const archer = result.recommendations.find(
        (item) => item.player.playerId === 'p_archer',
      );

      expect(archer?.rank).toBe(rank);
      expect(archer?.ranking?.reasons[0].code).toBe(reason);
    },
  );

  it('needs review, and is not adverse, when destinations conflict', async () => {
    const { result } = await setup({
      evidence: {
        completedTransfers: [
          completedTransfer({ playerId: 'p_archer' }),
          completedTransfer({
            recordId: 'transfer-2',
            playerId: 'p_archer',
            toClubId: 'c_elsewhere',
          }),
        ],
      },
    }).analyse(CLUB_STEPS, draft(), { ...REQUEST, recommendationCount: 5 });

    expect(result.recommendations.at(-1)).toMatchObject({
      player: { playerId: 'p_archer' },
      ranking: {
        tier: 'needs_review',
        reasons: [
          { code: 'conflicting_transfer_records' },
          { code: 'no_adverse_signal_identified' },
        ],
      },
    });
  });
});

describe('transfers that say where a player is now', () => {
  const five = { ...REQUEST, recommendationCount: 5 };
  // Everybody was last observed on 2026-08-27, Archer at c_p_archer.
  const LAST_SEEN = '2026-08-27';
  const move = (overrides: Partial<CompletedTransfer>) =>
    completedTransfer({
      playerId: 'p_archer',
      fromClubId: 'c_p_archer',
      toClubId: HOME,
      completedDate: LAST_SEEN,
      ...overrides,
    });
  const run = async (completedTransfers: CompletedTransfer[]) => {
    const { result } = await setup({
      evidence: { completedTransfers },
      // Everybody else can be scored, so nothing but a transfer costs a place.
      pool: POOL.filter((item) => item.playerId !== 'p_ennis'),
    }).analyse(CLUB_STEPS, draft(), five);

    expect(parseTransferAnalysisResult(result)).toEqual(result);

    return result;
  };
  const archerOf = (result: TransferAnalysisResult) =>
    result.recommendations.find((item) => item.player.playerId === 'p_archer');

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-01T10:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, CompletedTransfer[]]>([
    ['after the last appearance', [move({ completedDate: '2026-08-28' })]],
    ['on the day of the last appearance', [move({})]],
    ['on loan', [move({ type: 'loan' })]],
    ['back from a loan', [move({ type: 'loan_return' })]],
    [
      'at the end of a chain of one day',
      [
        move({ recordId: 'last', fromClubId: 'c_x' }),
        move({ recordId: 'first', toClubId: 'c_x' }),
      ],
    ],
  ])('leaves out a player who joined the club %s', async (_label, moves) => {
    const result = await run(moves);

    expect(ids(result)).toEqual(['p_tie_a', 'p_tie_b', 'p_brook', 'p_cole']);
    expect(result.recruitment?.pool).toMatchObject({
      scored: 5,
      excludedAlreadyAtClub: 1,
      excludedSellingClub: 0,
      ranked: 4,
    });
    expect(result.shortfall?.causes).toEqual([
      {
        code: 'already_at_club',
        statement: expect.stringContaining(
          '1 of the players with enough football evidence is documented',
        ),
      },
    ]);
    expect(result.executiveSummary).toContain('1 of those scored was left out');
    expect(result.executiveSummary).not.toContain('excluded by policy');
    expect(JSON.stringify(result.recommendations)).not.toContain('p_archer');
  });

  it.each<[string, CompletedTransfer[]]>([
    [
      'was observed elsewhere on a later day',
      [move({ completedDate: '2026-08-26' })],
    ],
    [
      'has moved on since',
      [
        move({ recordId: 'joined' }),
        move({
          recordId: 'left',
          fromClubId: HOME,
          toClubId: 'c_x',
          completedDate: '2026-09-01',
        }),
      ],
    ],
    [
      'only passed through the club',
      [
        move({ recordId: 'joined' }),
        move({ recordId: 'left', fromClubId: HOME, toClubId: 'c_x' }),
      ],
    ],
    [
      'has sources that disagree',
      [
        move({ recordId: 'a' }),
        move({ recordId: 'b', source: 'Another Source', toClubId: 'c_x' }),
      ],
    ],
    [
      'has a chain with a missing link',
      [
        move({ recordId: 'a', fromClubId: null, toClubId: 'c_x' }),
        move({ recordId: 'b', fromClubId: 'c_x' }),
      ],
    ],
    [
      'has only a record dated after the assessment',
      [move({ completedDate: '2026-12-02', asOfDate: '2026-12-02' })],
    ],
  ])('keeps a player who %s', async (_label, moves) => {
    const result = await run(moves);

    expect(archerOf(result)).toBeDefined();
    expect(result.recruitment?.pool.excludedAlreadyAtClub).toBe(0);
    expect(result.shortfall).toBeNull();
  });

  it('keeps a player with a later transfer to an unidentified club', async () => {
    const withheld = (completedDate: string) =>
      setup({
        evidence: {
          completedTransfers: [move({})],
          withheldTransfers: [
            withheldTransfer({ playerId: 'p_archer', completedDate }),
          ],
        },
      }).analyse(CLUB_STEPS, draft(), five);
    const { result } = await withheld('2026-08-31');

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(archerOf(result)).toMatchObject({
      ranking: {
        tier: 'needs_review',
        reasons: [
          { code: 'conflicting_transfer_records' },
          { code: 'no_adverse_signal_identified' },
        ],
      },
      feasibility: {
        signals: {
          recentTransfer: { reason: 'later_transfer_unidentified' },
        },
      },
    });
    expect(result.recruitment?.pool.excludedAlreadyAtClub).toBe(0);

    // On the same date it may be the same move, which is not certain either.
    const sameDay = await withheld(LAST_SEEN);

    expect(archerOf(sameDay.result)?.ranking?.tier).toBe('needs_review');
    // An earlier one says nothing about where the player is now.
    expect(archerOf((await withheld('2026-08-01')).result)).toBeUndefined();
  });

  describe('and who owns them', () => {
    const BORROWER = 'c_p_archer';
    const loan = (overrides: Partial<CompletedTransfer> = {}) =>
      move({
        recordId: 'loan',
        fromClubId: HOME,
        toClubId: BORROWER,
        completedDate: '2026-08-01',
        type: 'loan',
        ...overrides,
      });
    const earlier = (overrides: Partial<CompletedTransfer>) =>
      move({
        recordId: 'earlier',
        fromClubId: 'c_x',
        completedDate: '2025-07-01',
        ...overrides,
      });

    const signed = earlier({ type: 'permanent' });
    const other = 'Another Source';
    const older = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        earlier({
          recordId: `old-${index}`,
          fromClubId: null,
          toClubId: `c_${index}`,
          completedDate: `${2010 + index}-07-01`,
        }),
      );

    it.each<[string, CompletedTransfer[]]>([
      ['after signing them', [signed, loan()]],
      [
        'since the first day of the season',
        [signed, loan({ completedDate: '2026-07-01' })],
      ],
      [
        'on the day of an appearance elsewhere',
        [signed, loan({ toClubId: 'c_y', completedDate: LAST_SEEN })],
      ],
      [
        'after a move of unstated type',
        [earlier({ type: 'not_stated' }), loan()],
      ],
      [
        'after signing them, and an earlier loan and its return',
        [
          signed,
          loan({ recordId: 'l', completedDate: '2025-09-01' }),
          move({
            recordId: 'r',
            fromClubId: BORROWER,
            type: 'loan_return',
            completedDate: '2026-01-10',
          }),
          loan(),
        ],
      ],
      [
        'after an earlier loan without a recorded return',
        [
          signed,
          loan({ recordId: 'l', toClubId: 'c_y', completedDate: '2025-09-01' }),
          loan(),
        ],
      ],
      [
        'after borrowing them first, and then signing them',
        [
          earlier({ type: 'loan' }),
          earlier({
            recordId: 'bought',
            type: 'permanent',
            completedDate: '2026-01-10',
          }),
          loan(),
        ],
      ],
      [
        'on the day they signed',
        [earlier({ completedDate: '2026-08-01' }), loan()],
      ],
      [
        'after selling them and buying them back',
        [
          signed,
          earlier({
            recordId: 'sold',
            type: 'permanent',
            fromClubId: HOME,
            toClubId: 'c_y',
            completedDate: '2025-09-01',
          }),
          earlier({
            recordId: 'back',
            type: 'not_stated',
            fromClubId: 'c_y',
            completedDate: '2026-01-10',
          }),
          loan(),
        ],
      ],
      [
        'after one transfer fewer than are quoted',
        [...older(7), signed, loan()],
      ],
      [
        'by two sources',
        [signed, loan(), loan({ recordId: 'b', source: other })],
      ],
    ])('leaves out a player lent by the club %s', async (_label, moves) => {
      const result = await run(moves);

      expect(archerOf(result)).toBeUndefined();
      expect(result.recruitment?.pool).toMatchObject({
        scored: 5,
        excludedAlreadyAtClub: 0,
        excludedOnLoanFromClub: 1,
        ranked: 4,
      });
      expect(result.shortfall?.causes).toEqual([
        {
          code: 'on_loan_from_club',
          statement: expect.stringMatching(
            /signed by the recruiting club and lent out this season\..*not confirmed/,
          ),
        },
      ]);
      expect(result.executiveSummary).toContain(
        'no loan end date is held to confirm',
      );
    });

    it.each<[string, CompletedTransfer[]]>([
      [
        'was then sold to the borrower',
        [
          signed,
          loan(),
          loan({
            recordId: 'sale',
            type: 'permanent',
            completedDate: '2026-08-20',
          }),
        ],
      ],
      [
        'then moved on to a third club',
        [
          signed,
          loan(),
          loan({
            recordId: 'next',
            fromClubId: BORROWER,
            toClubId: 'c_y',
            completedDate: '2026-09-01',
          }),
        ],
      ],
      [
        'was lent out again by the borrower, whoever owns them',
        [
          signed,
          loan(),
          loan({
            recordId: 'next',
            fromClubId: BORROWER,
            toClubId: 'c_y',
            type: 'loan',
            completedDate: '2026-09-01',
          }),
        ],
      ],
      ['was lent last season', [signed, loan({ completedDate: '2026-06-30' })]],
      ['was lent by the club, with no signing documented', [loan()]],
      [
        'came back from a loan, with no signing documented',
        [earlier({ type: 'loan_return' }), loan()],
      ],
      ...(['loan_return', 'not_stated'] as const).map(
        (type): [string, CompletedTransfer[]] => [
          `was borrowed, lent on, and returned as ${type}`,
          [
            earlier({ type: 'loan' }),
            loan({ recordId: 'l', completedDate: '2025-09-01' }),
            move({
              recordId: 'r',
              fromClubId: type === 'not_stated' ? null : BORROWER,
              type,
              completedDate: '2026-01-10',
            }),
            loan(),
          ],
        ],
      ),
      ...[
        ['2025-07-01', '2025-07-02'],
        ['2025-07-02', '2025-07-01'],
      ].map(([borrowed, bought]): [string, CompletedTransfer[]] => [
        `was borrowed on ${borrowed} and signed on ${bought}, by different sources`,
        [
          earlier({ type: 'loan', completedDate: borrowed }),
          earlier({
            recordId: 'b',
            source: other,
            type: 'permanent',
            completedDate: bought,
          }),
          loan(),
        ],
      ]),
      [
        'was sold before the signing, by a source that dates it differently',
        [
          signed,
          earlier({
            recordId: 'b',
            source: other,
            fromClubId: HOME,
            toClubId: 'c_y',
            completedDate: '2025-06-30',
          }),
          loan(),
        ],
      ],
      [
        'left in a way not stated and came back, perhaps from a loan',
        [
          signed,
          earlier({
            recordId: 'left',
            type: 'not_stated',
            fromClubId: HOME,
            toClubId: 'c_y',
            completedDate: '2025-09-01',
          }),
          earlier({
            recordId: 'back',
            type: 'not_stated',
            fromClubId: 'c_y',
            completedDate: '2026-01-10',
          }),
          loan(),
        ],
      ],
      ['has as many transfers as are quoted', [...older(8), signed, loan()]],
      ['was seen at a third club since', [signed, loan({ toClubId: 'c_y' })]],
      ['was lent by another club', [signed, loan({ fromClubId: 'c_x' })]],
      ['was lent by a club not given', [signed, loan({ fromClubId: null })]],
      [
        'left by a move of unstated type',
        [signed, loan({ type: 'not_stated' })],
      ],
      [
        'was only borrowed by the club itself',
        [earlier({ type: 'loan' }), loan()],
      ],
      [
        'had been sold by the club, without a return',
        [earlier({ fromClubId: HOME, toClubId: 'c_x' }), loan()],
      ],
      [
        'has sources that disagree on the borrower',
        [
          signed,
          loan(),
          loan({ recordId: 'b', source: 'Another Source', toClubId: 'c_y' }),
        ],
      ],
      [
        'has sources that disagree on whether it was a loan',
        [
          signed,
          loan(),
          loan({ recordId: 'b', source: 'Another Source', type: 'permanent' }),
        ],
      ],
      [
        'has sources that disagree on how they joined',
        [
          earlier({ type: 'permanent' }),
          earlier({ recordId: 'b', source: 'Another Source', type: 'loan' }),
          loan(),
        ],
      ],
    ])('keeps a player who %s', async (_label, moves) => {
      const result = await run(moves);

      expect(archerOf(result)).toBeDefined();
      expect(result.recruitment?.pool).toMatchObject({
        excludedAlreadyAtClub: 0,
        excludedOnLoanFromClub: 0,
      });
    });

    it('counts a player whose loan has ended as at the club', async () => {
      const back = move({
        recordId: 'back',
        fromClubId: BORROWER,
        type: 'loan_return',
        completedDate: '2026-09-01',
      });

      expect(
        (await run([signed, loan(), back])).recruitment?.pool,
      ).toMatchObject({
        excludedAlreadyAtClub: 1,
        excludedOnLoanFromClub: 0,
      });
    });

    it('keeps a player with a later transfer to an unidentified club', async () => {
      const { result } = await setup({
        evidence: {
          completedTransfers: [signed, loan()],
          withheldTransfers: [
            withheldTransfer({
              playerId: 'p_archer',
              completedDate: '2026-09-01',
            }),
          ],
        },
      }).analyse(CLUB_STEPS, draft(), five);

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(archerOf(result)).toBeDefined();
    });

    describe('with earlier transfers from API-Football', () => {
      /** The evidence for stored rows, as the application reads them. */
      const evidenceOf = async (
        rows: (Omit<CompletedTransfer, 'toClubId' | 'completedDate'> &
          Pick<WithheldTransfer, 'toClubId' | 'completedDate'>)[],
        file: CompletedTransfer[] = [],
      ) => {
        const { completedTransfers, withheldTransfers } =
          await new ApiFootballRecruitmentEvidenceSource({
            query: vi.fn(async (sql: string): Promise<any> =>
              sql === STORED_TRANSFERS_SQL
                ? rows.map((row) => ({ ...row, providerType: null }))
                : [],
            ),
          }).findEvidence({ clubIds: [], playerIds: ['p_archer'] });

        return {
          completedTransfers: [...file, ...completedTransfers],
          withheldTransfers,
        };
      };
      const analyse = async (
        evidence: Awaited<ReturnType<typeof evidenceOf>>,
      ) => {
        const { result } = await setup({ evidence }).analyse(
          CLUB_STEPS,
          draft(),
          five,
        );

        expect(parseTransferAnalysisResult(result)).toEqual(result);

        return result;
      };
      const bought = (date: string) => earlier({ completedDate: date });
      const elsewhere = (
        toClubId: string | null,
        date: string | null,
        fromClubId: string | null = HOME,
      ) => ({
        ...earlier({ recordId: 'elsewhere', fromClubId }),
        source: 'API-Football',
        toClubId,
        completedDate: date,
      });

      it.each(['c_y', null])(
        'keeps a player the club sold before the loan, to club %j',
        async (toClubId) => {
          const result = await analyse(
            await evidenceOf([
              bought('2023-07-01'),
              elsewhere(toClubId, '2025-07-01'),
              loan(),
            ]),
          );

          expect(archerOf(result)).toBeDefined();
        },
      );

      it.each([BORROWER, null])(
        'keeps a player another source has sold just before the loan, to club %j',
        async (toClubId) => {
          const result = await analyse(
            await evidenceOf(
              [elsewhere(toClubId, '2026-07-31')],
              [bought('2023-07-01'), loan()],
            ),
          );

          expect(archerOf(result)).toBeDefined();
        },
      );

      it.each(['c_y', null])(
        'keeps a player whose sale, to club %j, another source dates before the signing',
        async (toClubId) => {
          for (const fromClubId of [HOME, null]) {
            const result = await analyse(
              await evidenceOf(
                [elsewhere(toClubId, '2025-06-30', fromClubId)],
                [signed, loan()],
              ),
            );

            expect(archerOf(result)).toBeDefined();
          }
        },
      );

      it.each(['c_y', null])(
        'keeps a player with an undated transfer, to club %j',
        async (toClubId) => {
          const result = await analyse(
            await evidenceOf([signed, elsewhere(toClubId, null), loan()]),
          );

          expect(archerOf(result)).toBeDefined();
        },
      );

      it('keeps a borrowed player back from a loan to an unidentified club', async () => {
        const result = await analyse(
          await evidenceOf([
            earlier({ type: 'loan' }),
            elsewhere(null, '2025-09-01'),
            earlier({
              recordId: 'back',
              fromClubId: null,
              type: 'not_stated',
              completedDate: '2026-01-10',
            }),
            loan(),
          ]),
        );

        expect(archerOf(result)).toBeDefined();
      });

      it.each([
        ['2023-06-30', 'c_x', false],
        ['2023-06-30', null, false],
        ['2023-07-01', HOME, true],
      ])(
        'signed on 2023-07-01, after a move on %s from %j to an unidentified club, stays in: %s',
        async (date, from, kept) => {
          const result = await analyse(
            await evidenceOf([
              bought('2023-07-01'),
              { ...elsewhere(null, date, from), source: signed.source },
              loan(),
            ]),
          );

          expect(archerOf(result) !== undefined).toBe(kept);
        },
      );

      it('stores what kept the player in, and rechecks by it', async () => {
        const result = structuredClone(
          await analyse(
            await evidenceOf([
              bought('2023-07-01'),
              elsewhere(null, '2025-07-01'),
              loan(),
            ]),
          ),
        );
        const { recentTransfer } = archerOf(result)!.feasibility!.signals;
        const [stored] = recentTransfer.withheldTransfers!;
        const rejected = (issue: RegExp) =>
          expect(() => parseTransferAnalysisResult(result)).toThrow(issue);

        // No gap in where the player is: the loan is later.
        expect(recentTransfer).toMatchObject({
          status: 'recent_transfer',
          reason: null,
        });
        expect(stored).toEqual({
          recordId: 'elsewhere',
          source: 'API-Football',
          playerId: 'p_archer',
          fromClubId: HOME,
          toClubId: null,
          completedDate: '2025-07-01',
        });

        recentTransfer.withheldTransfers = [];
        rejected(/is documented as signed and lent out by the recruiting club/);

        recentTransfer.withheldTransfers = [
          { ...stored, completedDate: '2026-09-01' },
        ];
        rejected(/recentTransfer\.status must be "conflicting"/);

        recentTransfer.withheldTransfers = [
          { ...stored, completedDate: 'soon' },
        ];
        rejected(/withheldTransfers\[0\]\.completedDate/);

        recentTransfer.withheldTransfers = [{ ...stored, playerId: 'p_brook' }];
        rejected(/quotes evidence about another player/);

        delete recentTransfer.withheldTransfers;
        rejected(/must have withheldTransfers/);
      });
    });

    it('explains an empty list by loans, and a result must say so', async () => {
      const players = ['p_archer', 'p_tie_a', 'p_tie_b', 'p_brook', 'p_cole'];
      const result = structuredClone(
        await run(
          players.flatMap((playerId) => [
            { ...signed, recordId: `signed-${playerId}`, playerId },
            loan({
              recordId: `loan-${playerId}`,
              playerId,
              completedDate: LAST_SEEN,
            }),
          ]),
        ),
      );

      expect(result).toMatchObject({
        outcome: 'insufficient_evidence',
        missingEvidence: [],
        shortfall: { causes: [{ code: 'on_loan_from_club' }] },
      });

      result.shortfall!.causes![0].code = 'pool_truncated';

      expect(() => parseTransferAnalysisResult(result)).toThrow(
        /shortfall\.causes having on_loan_from_club/,
      );
    });

    it.each<[string, (result: TransferAnalysisResult) => void, RegExp]>([
      [
        'a recommended player who was lent out by the club',
        (result) => {
          for (const item of archerOf(result)!.feasibility!.signals
            .recentTransfer.evidence) {
            item.fromClubId = item.type === 'loan' ? HOME : item.fromClubId;
          }
        },
        /is documented as signed and lent out by the recruiting club/,
      ],
      [
        'a missing count',
        (result) => {
          delete result.recruitment!.pool.excludedOnLoanFromClub;
        },
        /must have excludedOnLoanFromClub under ranking policy 1\.2\.0/,
      ],
      [
        'a count that does not add up',
        (result) => {
          result.recruitment!.pool.excludedOnLoanFromClub = 1;
        },
        /scored does not add up/,
      ],
    ])('rejects %s in a stored result', async (_label, edit, issue) => {
      const result = structuredClone(
        await run([signed, loan({ fromClubId: 'c_x' })]),
      );

      edit(result);

      expect(() => parseTransferAnalysisResult(result)).toThrow(issue);
    });
  });

  it.each([9, 10])(
    'keeps a player whose latest club is unidentified, beside %i undated transfers',
    async (undated) => {
      const { result } = await setup({
        evidence: {
          completedTransfers: [move({})],
          withheldTransfers: [
            ...Array.from({ length: undated }, (_, index) =>
              withheldTransfer({
                recordId: `a-${index}`,
                playerId: 'p_archer',
                completedDate: null,
              }),
            ),
            withheldTransfer({
              playerId: 'p_archer',
              completedDate: '2026-09-01',
            }),
          ],
        },
      }).analyse(CLUB_STEPS, draft(), five);
      const { signals, limitations } = archerOf(result)!.feasibility!;

      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(signals.recentTransfer.reason).toBe('later_transfer_unidentified');
      expect(signals.recentTransfer.withheldTransfers).toHaveLength(10);
      expect(limitations.join(' ').includes('most recent records')).toBe(
        undated === 10,
      );
    },
  );

  it('explains an empty list by it, and claims no missing evidence', async () => {
    const result = await run(
      ['p_archer', 'p_tie_a', 'p_tie_b', 'p_brook', 'p_cole'].map((playerId) =>
        move({ recordId: playerId, playerId }),
      ),
    );

    expect(result).toMatchObject({
      outcome: 'insufficient_evidence',
      missingEvidence: [],
      shortfall: { causes: [{ code: 'already_at_club' }] },
    });
  });

  it('ranks a player back from loan by score, unlike a recent signing', async () => {
    const back = move({ toClubId: 'c_p_archer', fromClubId: 'c_x' });
    const [returned, signed] = [
      await run([{ ...back, type: 'loan_return' }]),
      await run([{ ...back, type: 'permanent' }]),
    ];

    expect(archerOf(returned)).toMatchObject({
      rank: 1,
      ranking: {
        tier: 'no_identified_barrier',
        reasons: [{ code: 'no_adverse_signal_identified' }],
      },
      feasibility: { signals: { recentTransfer: { status: 'loan_return' } } },
    });
    expect(archerOf(signed)).toMatchObject({
      rank: 5,
      ranking: { reasons: [{ code: 'recent_transfer' }] },
    });
    expect(archerOf(returned)?.suitability).toEqual(
      archerOf(signed)?.suitability,
    );
  });

  describe('in stored results', () => {
    const chain = [
      move({ recordId: 'a', fromClubId: 'c_x', toClubId: 'c_y' }),
      move({ recordId: 'b', fromClubId: 'c_y', toClubId: 'c_z' }),
    ];

    /** Archer's chain as ranking policy 1.1.0 judged and stored it. */
    async function stored(): Promise<TransferAnalysisResult> {
      const older = structuredClone(await run(chain));
      const { pool, rankingPolicy } = older.recruitment!;

      rankingPolicy.version = '1.1.0';
      delete pool.excludedAlreadyAtClub;
      delete pool.excludedOnLoanFromClub;
      pool.tiers.documented_adverse_signals--;
      pool.tiers.needs_review++;

      for (const item of older.recommendations) {
        delete item.feasibility!.signals.recentTransfer.withheldTransfers;
        item.ranking!.policyVersion = '1.1.0';
      }

      const archer = archerOf(older)!;

      archer.feasibility!.signals.recentTransfer.status = 'conflicting';
      archer.ranking!.tier = 'needs_review';
      archer.ranking!.reasons = [
        { code: 'conflicting_transfer_records', statement: 'Two clubs.' },
        { code: 'no_adverse_signal_identified', statement: 'None.' },
      ];

      return older;
    }

    it('checks a result of policy 1.1.0 by its own rules', async () => {
      const older = await stored();

      expect(parseTransferAnalysisResult(older)).toEqual(older);

      archerOf(older)!.feasibility!.signals.recentTransfer.status =
        'recent_transfer';

      expect(() => parseTransferAnalysisResult(older)).toThrow(
        /recentTransfer\.status must be "conflicting"/,
      );
    });

    it('keeps the policy flags of 1.1.0, for every club of a chain', async () => {
      const older = await stored();

      older.criteria.recruitmentPolicy = {
        maxFeePerPlayerGbp: null,
        excludedSellingClubIds: ['c_y'],
      };

      for (const item of older.recommendations) {
        item.feasibility!.policy = {
          status: 'no_restriction_found',
          appliedToSelection: true,
          flags: [],
        };
      }

      const archer = archerOf(older)!;

      archer.feasibility!.policy = {
        status: 'needs_review',
        appliedToSelection: true,
        flags: [
          {
            code: 'possible_excluded_selling_club',
            strength: 'indicative',
            clubIds: ['c_y'],
            statement: 'Perhaps there.',
          },
        ],
      };
      archer.ranking!.reasons.unshift({
        code: 'possible_excluded_selling_club',
        statement: 'Perhaps there.',
      });

      expect(parseTransferAnalysisResult(older)).toEqual(older);
    });

    it('does not hold the new exclusion against policy 1.1.0', async () => {
      const older = await stored();
      const { recentTransfer } = archerOf(older)!.feasibility!.signals;

      for (const item of recentTransfer.evidence) {
        item.toClubId = HOME;
      }

      recentTransfer.status = 'recent_transfer';
      archerOf(older)!.ranking!.tier = 'documented_adverse_signals';
      archerOf(older)!.ranking!.reasons = [
        { code: 'recent_transfer', statement: 'Recent.' },
      ];
      older.recruitment!.pool.tiers.documented_adverse_signals++;
      older.recruitment!.pool.tiers.needs_review--;

      expect(parseTransferAnalysisResult(older)).toEqual(older);
    });

    it.each<[string, (result: TransferAnalysisResult) => void, RegExp]>([
      [
        'the old finding for a chain',
        (result) => {
          archerOf(result)!.feasibility!.signals.recentTransfer.status =
            'conflicting';
        },
        /recentTransfer\.status must be "recent_transfer"/,
      ],
      [
        'a player who is already at the recruiting club',
        (result) => {
          for (const item of archerOf(result)!.feasibility!.signals
            .recentTransfer.evidence) {
            item.toClubId = HOME;
          }
        },
        /is documented as already at the recruiting club/,
      ],
      [
        'a missing count of players already at the club',
        (result) => {
          delete result.recruitment!.pool.excludedAlreadyAtClub;
        },
        /must have excludedAlreadyAtClub under ranking policy 1\.2\.0/,
      ],
      [
        'a count that does not add up',
        (result) => {
          result.recruitment!.pool.excludedAlreadyAtClub = 1;
        },
        /scored does not add up/,
      ],
    ])('rejects %s in a current result', async (_label, edit, issue) => {
      const result = structuredClone(await run(chain));

      edit(result);

      expect(() => parseTransferAnalysisResult(result)).toThrow(issue);
    });

    it('rejects a shortfall that hides who was already at the club', async () => {
      const result = structuredClone(await run([move({})]));

      result.shortfall!.causes![0].code = 'pool_truncated';

      expect(() => parseTransferAnalysisResult(result)).toThrow(
        /shortfall\.causes having already_at_club/,
      );
    });
  });
});

describe('club recruitment profiles', () => {
  const five = { ...REQUEST, recommendationCount: 5 };
  // Without a preference: archer, tie_a, tie_b, brook, cole.
  const PLAIN = ['p_archer', 'p_tie_a', 'p_tie_b', 'p_brook', 'p_cole'];
  const born = (playerId: string, date: string) =>
    dateOfBirth({ recordId: `dob-${playerId}`, playerId, dateOfBirth: date });
  // 33, 30 and 22 at the assessment; tie_b and cole are not recorded.
  const datesOfBirth = [
    born('p_archer', '1993-05-01'),
    born('p_tie_a', '1996-05-01'),
    born('p_brook', '2004-05-01'),
  ];
  const young = recruitmentProfile({ clubId: HOME });
  const experienced = recruitmentProfile(
    { clubId: HOME, profileId: 'experienced' },
    { preferredMinAge: 28, preferredMaxAge: 34, rationale: 'experience' },
  );
  const suitabilities = (result: TransferAnalysisResult) =>
    Object.fromEntries(
      result.recommendations.map((item) => [
        item.player.playerId,
        item.suitability,
      ]),
    );
  const preferenceOf = (result: TransferAnalysisResult, playerId: string) =>
    result.recommendations.find((item) => item.player.playerId === playerId)!
      .recruitmentPreference!;

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-01T10:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, ClubRecruitmentProfile[]]>([
    ['without a profile', []],
    ['with a profile of another club only', [recruitmentProfile()]],
    ['with a disabled profile', [{ ...young, enabled: false }]],
  ])('keeps the order %s, whatever the ages', async (_label, profiles) => {
    const { result } = await setup({
      evidence: { datesOfBirth },
      profiles,
    }).analyse(CLUB_STEPS, draft(), five);

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(ids(result)).toEqual(PLAIN);

    for (const item of result.recommendations) {
      expect(item.recruitmentPreference?.adjustment).toMatchObject({
        points: 0,
        rankingScore: item.suitability.score,
      });
    }

    // The age is still reported.
    expect(preferenceOf(result, 'p_archer').age.years).toBe(33);
    expect(result.limitations.map((item) => item.code)).not.toContain(
      'configured_recruitment_preference',
    );
  });

  it('orders by the profile of the club, leaving scores alone and everybody in', async () => {
    const plain = await setup().analyse(CLUB_STEPS, draft(), five);
    const run = async (profile: ClubRecruitmentProfile) =>
      (
        await setup({
          evidence: { datesOfBirth },
          profiles: [profile],
        }).analyse(CLUB_STEPS, draft(), five)
      ).result;
    const [forYoung, again, forExperienced] = [
      await run(young),
      await run(young),
      await run(experienced),
    ];

    for (const result of [forYoung, forExperienced]) {
      expect(parseTransferAnalysisResult(result)).toEqual(result);
      expect(decodeAgain(result)).toEqual(result);
      expect(ids(result).toSorted()).toEqual(PLAIN.toSorted());
      expect(suitabilities(result)).toEqual(suitabilities(plain.result));
      expect(result.limitations.map((item) => item.code)).toContain(
        'configured_recruitment_preference',
      );
    }

    expect(again).toEqual(forYoung);
    // The older of two identical players falls behind the unknown age.
    expect(ids(forYoung).indexOf('p_tie_b')).toBeLessThan(
      ids(forYoung).indexOf('p_tie_a'),
    );
    expect(ids(forExperienced).indexOf('p_tie_a')).toBeLessThan(
      ids(forExperienced).indexOf('p_tie_b'),
    );
    expect(preferenceOf(forYoung, 'p_archer').adjustment.points).toBe(-5);
    expect(preferenceOf(forYoung, 'p_brook').adjustment.points).toBe(5);
    expect(preferenceOf(forExperienced, 'p_archer').adjustment.points).toBe(5);
    expect(preferenceOf(forYoung, 'p_cole')).toMatchObject({
      age: { status: 'unknown', reason: 'no_evidence' },
      adjustment: { reason: 'age_unknown', points: 0 },
    });
  });

  const decodeAgain = (result: TransferAnalysisResult) =>
    parseTransferAnalysisResult(JSON.parse(JSON.stringify(result)));

  it('never lifts a restriction or a tier', async () => {
    const { result } = await setup({
      evidence: {
        datesOfBirth,
        feeEstimates: [
          feeEstimate({
            playerId: 'p_tie_a',
            minGbp: 40_000_000,
            maxGbp: 50_000_000,
          }),
        ],
        // The preferred age, but recently transferred.
        completedTransfers: [completedTransfer({ playerId: 'p_brook' })],
      },
      profiles: [young],
    }).analyse(CLUB_STEPS, draft(), {
      ...five,
      recruitmentPolicy: {
        maxFeePerPlayerGbp: 20_000_000,
        budgetEnforcement: 'strict',
        excludedSellingClubIds: ['c_p_archer'],
      },
    });

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    // Archer is excluded by club, tie_a by fee.
    expect(ids(result)).toEqual(['p_tie_b', 'p_cole', 'p_brook']);
    expect(result.recommendations[2]).toMatchObject({
      ranking: { tier: 'documented_adverse_signals' },
      recruitmentPreference: { adjustment: { points: 5 } },
    });
  });

  it('fails, rather than ranking without it, when the profile cannot be read', async () => {
    await expect(
      setup({
        findProfile: async () => {
          throw new Error('profiles unreachable');
        },
      }).analyse(CLUB_STEPS, draft()),
    ).rejects.toThrow('profiles unreachable');
  });

  it('gives the LLM the finished facts, and has it raise an unknown age', async () => {
    let sent = '';

    vi.spyOn(Logger.prototype, 'warn').mockReturnValue();

    const { result } = await setup({
      evidence: { datesOfBirth: [datesOfBirth[0]] },
      profiles: [young],
      narrative: (request) => {
        sent = request.messages[0].content as string;

        return '{}';
      },
    }).analyse(CLUB_STEPS, draft(), five);
    const { players } = JSON.parse(
      sent.slice('Facts:\n'.length),
    ) as ReportFacts;
    const facts = (playerId: string) =>
      players.find((item) => item.playerId === playerId)!;
    const archer = preferenceOf(result, 'p_archer');
    const texts = facts('p_archer').facts.map((item) => item.text);

    expect(texts).toContain(archer.age.statement);
    expect(texts).toContain(archer.adjustment.statement);
    expect(texts).toContain(archer.limitations.join(' '));
    expect(facts('p_archer').concerns).toEqual([]);
    expect(facts('p_cole').concerns).toEqual([
      expect.stringMatching(/^r\d\.preference\.age$/),
    ]);

    // The application's own texts say the same.
    const cole = result.recommendations.find(
      (item) => item.player.playerId === 'p_cole',
    )!;

    expect(cole.uncertainties[0]).toContain('The age is unknown');
    expect(cole.explanation).toContain(
      preferenceOf(result, 'p_cole').adjustment.statement,
    );
  });

  describe('validation', () => {
    const adjusted = async () =>
      structuredClone(
        (
          await setup({
            evidence: { datesOfBirth },
            profiles: [young],
          }).analyse(CLUB_STEPS, draft(), five)
        ).result,
      );

    it.each<[string, (result: TransferAnalysisResult) => void, RegExp]>([
      [
        'a larger adjustment than the profile gives',
        (result) => {
          preferenceOf(result, 'p_cole').adjustment.points = 4;
        },
        /adjustment must be/,
      ],
      [
        'an age the evidence does not give',
        (result) => {
          preferenceOf(result, 'p_archer').age.years = 22;
        },
        /age finding must be/,
      ],
      [
        'an age without evidence',
        (result) => {
          preferenceOf(result, 'p_archer').age.evidence = [];
        },
        /age finding must be/,
      ],
      [
        "another club's profile",
        (result) => {
          for (const item of result.recommendations) {
            item.recruitmentPreference!.profile!.clubId = 'c_other';
          }
        },
        /profile must be of the requested club/,
      ],
      [
        'different profiles in one list',
        (result) => {
          preferenceOf(result, ids(result)[1]).profile!.name = 'Another';
        },
        /recruitmentPreference\.profile must be/,
      ],
      [
        'a missing preference',
        (result) => {
          delete result.recommendations[1].recruitmentPreference;
        },
        /must have a recruitmentPreference/,
      ],
      [
        'the order of the plain scores',
        (result) => {
          result.recommendations.sort(
            (a, b) =>
              PLAIN.indexOf(a.player.playerId) -
              PLAIN.indexOf(b.player.playerId),
          );
          result.recommendations.forEach((item, index) => {
            item.rank = index + 1;
          });
        },
        /belongs above the one ranked before it/,
      ],
    ])('rejects %s', async (_label, edit, issue) => {
      const result = await adjusted();

      edit(result);

      expect(() => parseTransferAnalysisResult(result)).toThrow(issue);
    });

    /** As ranking policy 1.0.0 stored it. */
    async function stored(): Promise<TransferAnalysisResult> {
      const { result } = await setup().analyse(CLUB_STEPS, draft(), five);
      const older = structuredClone(result);

      older.recruitment!.rankingPolicy.version = '1.0.0';
      delete older.recruitment!.pool.excludedAlreadyAtClub;
      delete older.recruitment!.pool.excludedOnLoanFromClub;

      for (const item of older.recommendations) {
        delete item.feasibility!.signals.recentTransfer.withheldTransfers;
        item.ranking!.policyVersion = '1.0.0';
        delete item.recruitmentPreference;
      }

      return older;
    }

    it('accepts a result of policy 1.0.0 unchanged, by its own rules', async () => {
      const older = await stored();

      expect(parseTransferAnalysisResult(older)).toEqual(older);

      older.recommendations.reverse();
      older.recommendations.forEach((item, index) => {
        item.rank = index + 1;
      });

      expect(() => parseTransferAnalysisResult(older)).toThrow(
        /belongs above the one ranked before it/,
      );
    });

    it('rejects a preference that policy 1.0.0 did not have', async () => {
      const older = await stored();

      older.recommendations[0].recruitmentPreference = preferenceOf(
        await adjusted(),
        ids(older)[0],
      );

      expect(() => parseTransferAnalysisResult(older)).toThrow(
        /must not have a recruitmentPreference/,
      );
    });
  });
});

describe('explanation phase', () => {
  /** A valid narrative for whatever facts the LLM was sent. */
  const narrate = (
    request: AgentLlmRequest,
    edit: (draft: NarrativeDraft, facts: ReportFacts) => void = () => {},
  ): string => {
    const facts = factsOf(request);
    const output: NarrativeDraft = {
      executiveSummary: {
        text: 'The final list answers the need up front.',
        evidence: ['report.selection'],
      },
      players: facts.players.map((item) => {
        const prefix = item.facts[0].ref.split('.')[0];

        return {
          playerId: item.playerId,
          explanation: {
            text: `${item.name} fits the role.`,
            evidence: [`${prefix}.score`],
          },
          strengths: [
            { text: 'Shoots often.', evidence: [`${prefix}.sample`] },
          ],
          risks: item.concerns.map((ref) => ({
            text: 'A documented concern.',
            evidence: [ref],
          })),
          uncertainties: [],
        };
      }),
    };

    edit(output, facts);

    return JSON.stringify(output);
  };
  const factsOf = (request: AgentLlmRequest) =>
    JSON.parse(
      (request.messages[0].content as string).slice('Facts:\n'.length),
    ) as ReportFacts;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
  });

  it('uses checked LLM texts, and changes nothing else', async () => {
    const plain = await setup().analyse(CLUB_STEPS, draft());
    const { analyse, requests } = setup({ narrative: narrate });
    const { result, usage } = await analyse(CLUB_STEPS, draft());

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(result.recruitment?.narrative).toEqual({
      source: 'llm',
      fallbackReason: null,
    });
    expect(result.recommendations[0].explanation).toBe(
      'Alex Archer fits the role.',
    );
    expect(untold(result)).toEqual(untold(plain.result));

    // One call, without tools, about the final players only.
    const [last] = requests.slice(-1);

    expect(requests).toHaveLength(4);
    expect(last.tools).toEqual([]);
    expect(factsOf(last).players.map((item) => item.playerId)).toEqual(
      ids(result),
    );
    expect(JSON.stringify(last)).not.toMatch(/p_brook|Ben Brook|p_cole/);
    // Tokens of both agent runs.
    expect(usage).toMatchObject({
      llmCalls: 4,
      toolCalls: 2,
      inputTokens: 400,
      outputTokens: 40,
    });
  });

  it.each([
    ['loan', true],
    ['not_stated', false],
  ] as const)(
    'after a %s by the club, says that the loan is not confirmed: %s',
    async (type, said) => {
      vi.useFakeTimers({
        now: new Date('2026-12-01T10:00:00Z'),
        toFake: ['Date'],
      });

      try {
        const ofArcher = { playerId: 'p_archer', type };
        const { result } = await setup({
          narrative: narrate,
          evidence: {
            completedTransfers: [
              completedTransfer({
                ...ofArcher,
                recordId: 'signed',
                type: 'permanent',
                toClubId: HOME,
                completedDate: '2025-07-01',
              }),
              completedTransfer({
                ...ofArcher,
                recordId: 'loan',
                fromClubId: HOME,
                toClubId: 'c_p_archer',
                completedDate: '2026-08-01',
              }),
            ],
          },
        }).analyse(CLUB_STEPS, draft());

        expect(result.recruitment?.narrative.source).toBe('llm');
        expect(parseTransferAnalysisResult(result)).toEqual(result);
        expect(
          result.executiveSummary.includes('no loan end date is held'),
        ).toBe(said);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  const untold = (result: TransferAnalysisResult) => ({
    ...result,
    executiveSummary: '',
    recruitment: { ...result.recruitment, narrative: null },
    recommendations: result.recommendations.map((item) => ({
      ...item,
      explanation: '',
      strengths: [],
      risks: [],
      uncertainties: [],
    })),
  });

  it.each<[string, (draft: NarrativeDraft, facts: ReportFacts) => void]>([
    ['another order', (output) => output.players.reverse()],
    ['a missing player', (output) => output.players.pop()],
    [
      'an added player',
      (output) =>
        output.players.push({ ...output.players[0], playerId: 'p_brook' }),
    ],
    [
      'a changed score',
      (output) => {
        output.players[0].explanation.text = 'Scores 99.9 of 100.';
      },
    ],
    [
      'an unknown reference',
      (output) => {
        output.players[0].explanation.evidence = ['r1.made_up'];
      },
    ],
    [
      "another player's facts",
      (output) => {
        output.players[0].explanation.evidence = ['r2.score'];
      },
    ],
    [
      'a player who was not selected',
      (output) => {
        output.executiveSummary.text = 'Ben Brook would be better.';
      },
    ],
    [
      'an unsupported feasibility claim',
      (output) => {
        output.players[0].explanation.text = 'Affordable and willing to join.';
      },
    ],
    [
      'an age and resale potential nobody recorded',
      (output) => {
        output.players[0].explanation.text =
          'A teenager with resale potential.';
      },
    ],
    [
      'an extra field',
      (output) => Object.assign(output.players[0], { score: 99 }),
    ],
  ])('discards every LLM text over %s', async (_label, edit) => {
    const { analyse } = setup({
      narrative: (request) => narrate(request, edit),
    });
    const plain = await setup().analyse(CLUB_STEPS, draft());
    const { result, usage } = await analyse(CLUB_STEPS, draft());

    expect(result.recruitment?.narrative).toEqual({
      source: 'application',
      fallbackReason: 'invalid',
    });
    expect(result.executiveSummary).toBe(plain.result.executiveSummary);
    expect(result.recommendations).toEqual(plain.result.recommendations);
    // What was spent is still counted.
    expect(usage.llmCalls).toBe(4);
  });

  it('discards texts that leave out a documented concern', async () => {
    const { result } = await setup({
      evidence: { rivalries: [rivalry({ clubIds: [HOME, 'c_p_archer'] })] },
      pool: [POOL[0]],
      narrative: (request) =>
        narrate(request, (output) => {
          output.players[0].risks = [];
        }),
    }).analyse(CLUB_STEPS, draft(), { ...REQUEST, recommendationCount: 1 });

    expect(result.recruitment?.narrative.fallbackReason).toBe('invalid');
    expect(result.recommendations[0].risks[0]).toMatch(/rival/i);
  });

  it('keeps the finished list when the LLM fails, without a failure event', async () => {
    const { result, events, usage } = await setup({
      narrative: () => {
        throw new Error('overloaded');
      },
    }).analyse(CLUB_STEPS, draft());

    expect(parseTransferAnalysisResult(result)).toEqual(result);
    expect(ids(result)).toEqual(['p_archer', 'p_tie_a']);
    expect(result.recruitment?.narrative.fallbackReason).toBe('unavailable');
    expect(events.map((event) => event.type)).not.toContain('agent_failed');
    expect(events.at(-1)?.type).toBe('agent_completed');
    expect(usage.llmCalls).toBe(4);
  });

  it('starts no call without recommendations', async () => {
    const { analyse, requests } = setup({ narrative: narrate, pool: [] });
    const { result } = await analyse(CLUB_STEPS, draft());

    expect(requests).toHaveLength(3);
    expect(result.recruitment?.narrative.fallbackReason).toBe(
      'nothing_recommended',
    );
    expect(codes(result)).toEqual(['few_candidates_found']);
  });

  it('explains the list itself from evidence, naming missing evidence as unknown', async () => {
    const { result } = await setup().analyse(CLUB_STEPS, draft());
    const [archer] = result.recommendations;

    expect(archer.explanation).toContain(
      `Alex Archer is ranked 1 with a suitability score of ${archer.suitability.score} of 100`,
    );
    expect(archer.explanation).toContain(
      'That does not establish that a transfer could be made.',
    );
    expect(archer.strengths.length).toBeGreaterThan(0);
    expect(result.executiveSummary).toContain('1. Alex Archer, striker');
  });
});

describe('events, deadline and failures', () => {
  it('describes the actual workflow, completed only once it is', async () => {
    const { events, usage } = await setup({
      narrative: () => 'not a narrative',
    }).analyse(CLUB_STEPS, draft());
    const outline = events
      .filter((event) => /^(agent|phase|llm_call_started)/.test(event.type))
      .map((event) =>
        'phase' in event
          ? `${event.type}:${event.phase}`
          : 'iteration' in event
            ? `${event.type}:${event.iteration}`
            : event.type,
      );

    expect(outline).toEqual([
      'agent_started',
      'phase_started:club_analysis',
      'llm_call_started:1',
      'llm_call_started:2',
      'llm_call_started:3',
      'phase_completed:club_analysis',
      'phase_started:candidate_selection',
      'phase_completed:candidate_selection',
      'phase_started:explanation',
      // Numbered on, though it is a run of its own.
      'llm_call_started:4',
      'phase_completed:explanation',
      'agent_completed',
    ]);
    expect(events.at(-1)).toMatchObject({ durationMs: usage.durationMs });
    // Nobody but the recommended, and no private evidence, is in the events.
    expect(JSON.stringify(events)).not.toContain(IMAGE);
  });

  it('reports one failure when a later phase fails, and no completion', async () => {
    const { analyse, candidateRepository, seen } = setup();

    candidateRepository.search.mockRejectedValue(new Error('db secret'));

    await expect(analyse(CLUB_STEPS, draft())).rejects.toThrow('db secret');

    const types = seen.map((event) => event.type);

    expect(types.filter((type) => type === 'agent_failed')).toHaveLength(1);
    expect(types).not.toContain('agent_completed');
    expect(JSON.stringify(seen)).not.toContain('db secret');
  });

  it('reports one failure when the agent fails', async () => {
    const { analyse, seen } = setup();

    await expect(analyse([], '')).rejects.toThrow();
    expect(seen.filter((event) => event.type === 'agent_failed')).toHaveLength(
      1,
    );
  });

  it('ends the workflow when an event of the explanation cannot be stored', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockReturnValue();

    const { service, load } = setup({ narrative: () => 'unused' });
    let phase = '';

    load([...CLUB_STEPS, JSON.stringify(draft())]);

    await expect(
      service.analyse(REQUEST, (event) => {
        if (event.type === 'phase_started') {
          phase = event.phase;
        }

        if (phase === 'explanation' && event.type === 'llm_call_started') {
          throw new Error('lease lost');
        }
      }),
    ).rejects.toThrow('lease lost');
  });

  it('stops selecting at the deadline of the whole workflow', async () => {
    const { analyse, candidateRepository, seen } = setup({
      limits: { timeoutMs: 400, reservedMs: 200, llmCallTimeoutMs: 100 },
    });

    candidateRepository.search.mockImplementation(() => new Promise(() => {}));

    const error = await failure(analyse(CLUB_STEPS, draft()));

    expect(error.code).toBe('deadline_exceeded');
    expect(seen.at(-1)).toMatchObject({
      type: 'agent_failed',
      error: expect.stringContaining('ran out of time'),
    });
  });

  it('explains the list itself when too little time is left', async () => {
    const { analyse, requests } = setup({
      narrative: () => 'unused',
      limits: { timeoutMs: 16_000, reservedMs: 6_000, llmCallTimeoutMs: 5_000 },
    });
    const { result } = await analyse(CLUB_STEPS, draft());

    expect(requests).toHaveLength(3);
    expect(result.recruitment?.narrative.fallbackReason).toBe('no_time_left');
  });
});

describe('validation of how a list was selected', () => {
  type Edit = (result: TransferAnalysisResult) => void;

  it.each<[string, Edit, RegExp]>([
    [
      'another order than the policy gives',
      ({ recommendations }) => {
        recommendations.reverse();
        recommendations.forEach((item, index) => {
          item.rank = index + 1;
        });
      },
      /belongs above the one ranked before it/,
    ],
    [
      'a tier the evidence does not support',
      ({ recommendations }) => {
        recommendations[0].ranking!.tier = 'documented_adverse_signals';
      },
      /ranking\.tier must be "no_identified_barrier"/,
    ],
    [
      'an invented reason',
      ({ recommendations }) => {
        recommendations[0].ranking!.reasons = [
          { code: 'documented_rivalry', statement: 'Rivals.' },
        ];
      },
      /ranking\.reasons codes must be/,
    ],
    [
      'a hidden truncation',
      ({ recruitment }) => {
        recruitment!.roles[0].eligiblePlayers = 500;
      },
      /truncated must say whether/,
    ],
    [
      'counts that do not add up',
      ({ recruitment }) => {
        recruitment!.pool.unscorable = 0;
      },
      /distinctPlayers does not add up/,
    ],
    [
      'fewer players than were ranked and requested',
      ({ recommendations }) => {
        recommendations.pop();
      },
      /the number of recommendations must be 2/,
    ],
    [
      'an exclusion over a fee without strict enforcement',
      ({ recruitment }) => {
        recruitment!.pool.excludedAboveFeeCap = 1;
        recruitment!.pool.ranked = 4;
        recruitment!.pool.tiers.no_identified_barrier = 4;
      },
      /needs strict budget enforcement/,
    ],
    [
      'a recommendation without its ranking',
      ({ recommendations }) => {
        delete recommendations[0].ranking;
      },
      /ranking/,
    ],
  ])('rejects %s', async (_label, edit, issue) => {
    const { result } = await setup().analyse(CLUB_STEPS, draft());
    const tampered = structuredClone(result);

    edit(tampered);

    expect(() => parseTransferAnalysisResult(tampered)).toThrow(issue);
  });
});

describe('transfer analysis execution limits', () => {
  const LIMITS = DEFAULT_TRANSFER_ANALYSIS_EXECUTION_LIMITS;

  it('budgets the tool calls the iterations allow', () => {
    expect(toolCallBudget(LIMITS)).toBe(15);
    expect(toolCallBudget({ maxIterations: 16, maxToolCalls: 40 })).toBe(15);
  });

  it('keeps the run and a safety margin within the processing lease', () => {
    expect(() => validateExecutionLimits(LIMITS)).not.toThrow();
    expect(
      LIMITS.timeoutMs + TRANSFER_ANALYSIS_LEASE_MARGIN_MS,
    ).toBeLessThanOrEqual(AGENT_RUN_PROCESSING_LEASE_MS);
  });

  it.each([
    [{ timeoutMs: 0 }, /timeoutMs/],
    [{ timeoutMs: AGENT_RUN_PROCESSING_LEASE_MS }, /processing lease/],
    [{ reservedMs: LIMITS.timeoutMs }, /reservedMs/],
    [{ llmCallTimeoutMs: 180_000 }, /llmCallTimeoutMs/],
  ])('rejects %j', (overrides, message) => {
    expect(() => validateExecutionLimits({ ...LIMITS, ...overrides })).toThrow(
      message,
    );
    // Also when the service is constructed.
    expect(() => setup({ limits: overrides })).toThrow(message);
  });
});
