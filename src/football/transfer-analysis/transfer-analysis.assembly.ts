import type { SearchDataCoverage } from '../recruitment/transfer-candidate.dto.js';
import { SMALL_SAMPLE_MATCHES } from '../recruitment/transfer-candidate.service.js';
import type { ObservedPosition } from '../squad/position-mapping.js';
import type { TransferFeasibilityAssessment } from './feasibility/transfer-feasibility.dto.js';
import type { Narrative } from './narrative/recommendation-narrative.validation.js';
import {
  applicationSummary,
  applicationTexts,
  positionLabel,
  type NarrativeSubject,
  type RankedRecommendation,
} from './narrative/recommendation-facts.js';
import type { RecruitmentPool } from './selection/recruitment-pool.service.js';
import { RECRUITMENT_RANKING_POLICY } from './selection/recruitment-ranking.policy.js';
import {
  RANKING_TIERS,
  type NarrativeFallbackReason,
  type RankingReason,
  type RankingReasonCode,
  type RankingTier,
  type RecruitmentRoleCoverage,
  type RecruitmentSelectionSummary,
  type ShortfallCause,
} from './selection/recruitment-selection.dto.js';
import {
  budgetEnforcement,
  type PlayerSelection,
  type PoolEvaluation,
  type RankedPlayer,
} from './selection/recruitment-selection.js';
import type {
  DraftObservation,
  TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import type {
  TransferAnalysisCoverage,
  TransferAnalysisCriteria,
  TransferAnalysisLimitation,
  TransferAnalysisResult,
} from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';
import {
  resolveReferences,
  type ClubEvidence,
} from './transfer-analysis.evidence.js';
import { TRANSFER_ANALYSIS_LIMITS } from './transfer-analysis.validation-primitives.js';

/*
 * Builds a TransferAnalysisResult from the verified club analysis and the
 * application's selection. Pure and deterministic. The LLM contributed the
 * tactical judgement and the needs; every player, figure, score, rank and
 * count comes from the football services or is calculated here.
 *
 * The caller validates the result with parseTransferAnalysisResult.
 */

export type VerifiedAnalysis = Pick<
  TransferAnalysisResult,
  'tacticalAssessment' | 'squadNeeds'
>;

export interface ReportInput {
  criteria: TransferAnalysisCriteria;
  /** Evidence gaps reported by the club analysis. */
  reportedGaps: readonly string[];
  club: ClubEvidence;
  analysis: VerifiedAnalysis;
  pool: RecruitmentPool;
  evaluation: PoolEvaluation;
  selection: PlayerSelection;
}

/** A report that is final but for its texts. */
export interface UnexplainedReport extends Omit<
  TransferAnalysisResult,
  'executiveSummary' | 'recommendations' | 'recruitment'
> {
  recommendations: RankedRecommendation[];
  recruitment: Omit<RecruitmentSelectionSummary, 'narrative'>;
}

export function assembleReport(input: ReportInput): UnexplainedReport {
  const { criteria, club, analysis, pool, evaluation, selection } = input;
  const requested = criteria.recommendationCount;
  // Never padded: nobody unscorable or excluded is ever in `ranked`.
  const selected = selection.ranked.slice(0, requested);
  const provided = selected.length;
  const causes = provided < requested ? shortfallCauses(input) : [];

  return {
    outcome: provided > 0 ? 'recommendations' : 'insufficient_evidence',
    criteria,
    ...analysis,
    recommendations: selected.map(recommendation),
    shortfall:
      provided < requested
        ? {
            requested,
            provided,
            reason: bounded(causes.map((item) => item.statement).join(' ')),
            causes,
          }
        : null,
    missingEvidence: missingEvidence(input.reportedGaps, causes),
    dataCoverage: dataCoverage(club, pool),
    limitations: limitations(club, pool, selected),
    recruitment: {
      rankingPolicy: { ...RECRUITMENT_RANKING_POLICY },
      budgetEnforcement: budgetEnforcement(criteria),
      poolLimitPerRole: pool.limitPerRole,
      minMinutes: pool.minMinutes,
      roles: roleCoverage(pool, evaluation),
      pool: {
        distinctPlayers: pool.candidates.length,
        observedInOwnSquad: evaluation.observedInOwnSquad,
        unscorable: evaluation.unscorable,
        scored: evaluation.scored.length,
        excludedAlreadyAtClub: selection.excluded.already_at_recruiting_club,
        excludedOnLoanFromClub: selection.excluded.on_loan_from_recruiting_club,
        excludedSellingClub: selection.excluded.excluded_selling_club,
        excludedAboveFeeCap: selection.excluded.above_fee_cap,
        ranked: selection.ranked.length,
        tiers: Object.fromEntries(
          RANKING_TIERS.map((tier) => [
            tier,
            selection.ranked.filter((item) => item.ranking.tier === tier)
              .length,
          ]),
        ) as Record<RankingTier, number>,
      },
      scope: scopeStatement(pool),
    },
  };
}

export function narrativeSubject(report: UnexplainedReport): NarrativeSubject {
  return {
    squadNeeds: report.squadNeeds,
    recommendations: report.recommendations,
    recruitment: report.recruitment,
    dataCoverage: report.dataCoverage,
    requested: report.criteria.recommendationCount,
  };
}

/** Said by the application, as nothing makes the LLM say it. */
function withLoanCaveat(
  summary: string,
  { recruitment: { pool } }: UnexplainedReport,
): string {
  const caveat =
    ' Players left out as lent out by the club are inferred to be on loan still: no loan end date is held to confirm it.';

  return (pool.excludedOnLoanFromClub ?? 0) > 0
    ? `${summary.slice(0, TRANSFER_ANALYSIS_LIMITS.maxTextLength - caveat.length)}${caveat}`
    : summary;
}

/** Adds the texts, and nothing else: whoever wrote them, the list is final. */
export function explainReport(
  report: UnexplainedReport,
  explanation:
    | { source: 'llm'; narrative: Narrative }
    | { source: 'application'; fallbackReason: NarrativeFallbackReason },
): TransferAnalysisResult {
  const written = explanation.source === 'llm' ? explanation.narrative : null;

  return {
    outcome: report.outcome,
    criteria: report.criteria,
    executiveSummary:
      written === null
        ? bounded(applicationSummary(narrativeSubject(report)))
        : withLoanCaveat(written.executiveSummary, report),
    tacticalAssessment: report.tacticalAssessment,
    squadNeeds: report.squadNeeds,
    recommendations: report.recommendations.map((item, index) => ({
      ...item,
      ...(written?.players[index] ?? applicationTexts(item)),
    })),
    shortfall: report.shortfall,
    missingEvidence: report.missingEvidence,
    dataCoverage: report.dataCoverage,
    limitations: report.limitations,
    recruitment: {
      ...report.recruitment,
      narrative: {
        source: explanation.source,
        fallbackReason:
          explanation.source === 'application'
            ? explanation.fallbackReason
            : null,
      },
    },
  };
}

// --- Tactical assessment and squad needs -------------------------------------

/**
 * Resolves every reference of the draft. A need becomes a recruitment role
 * only after this, so a role always rests on evidence the run retrieved.
 */
export function verifyAnalysis(
  draft: TransferAnalysisDraft,
  club: ClubEvidence,
): VerifiedAnalysis {
  const { status, summary, characteristics, limitations } =
    draft.tacticalAssessment;

  if (club.status !== 'available') {
    if (
      characteristics.length + limitations.length + draft.squadNeeds.length >
      0
    ) {
      throw new TransferAnalysisFailedError('unverifiable_output', [
        'the draft draws conclusions about a club without ingested matches in scope',
      ]);
    }

    return {
      tacticalAssessment: {
        status,
        summary,
        formations: [],
        matchesWithoutFormation: 0,
        characteristics: [],
        limitations: [],
      },
      squadNeeds: [],
    };
  }

  const issues: string[] = [];
  const observations = (
    items: readonly DraftObservation[],
    field: 'characteristics' | 'limitations',
  ) =>
    items.map((item, index) => ({
      statement: item.statement,
      evidence: resolveReferences(
        item.evidence,
        `tacticalAssessment.${field}[${index}].evidence`,
        club,
        issues,
      ),
    }));
  const { frequencies, matchesWithoutFormation } = club.tactical.formations;
  const analysis = {
    tacticalAssessment: {
      status,
      summary,
      formations: frequencies.map((item) => ({ ...item })),
      matchesWithoutFormation,
      characteristics: observations(characteristics, 'characteristics'),
      limitations: observations(limitations, 'limitations'),
    },
    squadNeeds: draft.squadNeeds.map((need, index) => ({
      position: need.position,
      priority: need.priority,
      rationale: need.rationale,
      evidence: resolveReferences(
        need.evidence,
        `squadNeeds[${index}].evidence`,
        club,
        issues,
      ),
    })),
  };

  if (issues.length > 0) {
    throw new TransferAnalysisFailedError('unverifiable_output', issues);
  }

  return analysis;
}

// --- Recommendations ---------------------------------------------------------

function recommendation(
  {
    candidate,
    need,
    scored,
    observedClub,
    competitiveContext,
    feasibility,
    ranking,
    preference,
  }: RankedPlayer,
  index: number,
): RankedRecommendation {
  const { leagueId, leagueName } = candidate.mostRecentAppearanceInScope;

  return {
    rank: index + 1,
    player: { playerId: candidate.playerId, name: candidate.name },
    mostRecentObservedClub: observedClub,
    league: { leagueId, name: leagueName },
    observedPositions: {
      lineupStarts: candidate.positions.lineupStarts,
      // Primary and secondary are mapped positions, never 'unknown'.
      primary: (candidate.positions.primary?.position ??
        null) as ObservedPosition | null,
      secondary: candidate.positions.secondary.map(
        (item) => item.position as ObservedPosition,
      ),
    },
    role: { position: need.position, description: need.roleDescription },
    suitability: scored.suitability,
    evidenceConfidence: {
      level: scored.evidenceConfidence.level,
      rationale: scored.evidenceConfidence.rationale,
    },
    statistics: scored.statistics,
    competitiveContext,
    feasibility,
    ranking: {
      policyId: RECRUITMENT_RANKING_POLICY.id,
      policyVersion: RECRUITMENT_RANKING_POLICY.version,
      tier: ranking.tier,
      reasons: ranking.reasons.map((code): RankingReason => ({
        code,
        statement: reasonStatement(code, feasibility),
      })),
    },
    recruitmentPreference: preference,
  };
}

function reasonStatement(
  code: RankingReasonCode,
  { fee, signals, policy }: TransferFeasibilityAssessment,
): string {
  switch (code) {
    case 'no_adverse_signal_identified':
      return 'No adverse signal is documented in the evidence held. Whatever is not held is unknown, not favourable.';
    case 'fee_unknown':
    case 'fee_estimate_within_cap':
    case 'fee_estimate_overlaps_cap':
    case 'fee_estimate_above_cap':
      return fee.statement;
    case 'possible_excluded_selling_club':
      return policy.flags.find((flag) => flag.code === code)!.statement;
    case 'reported_unavailable':
    case 'conflicting_availability_reports':
      return signals.availability.statement;
    case 'recent_transfer':
    case 'conflicting_transfer_records':
      return signals.recentTransfer.statement;
    case 'documented_rivalry':
      return signals.rivalry.statement;
    case 'material_sporting_step_down':
      return signals.sporting.statement;
    case 'materially_lower_reputation':
    case 'conflicting_reputation_scores':
      return signals.reputation.statement;
  }
}

// --- Pool --------------------------------------------------------------------

function roleCoverage(
  pool: RecruitmentPool,
  { scoredByRole }: PoolEvaluation,
): RecruitmentRoleCoverage[] {
  return pool.roles.map((role) =>
    role.status === 'searched'
      ? {
          position: role.position,
          status: role.status,
          reason: null,
          searchedBy: role.searchedBy,
          eligiblePlayers: role.eligiblePlayers,
          pooledPlayers: role.playerIds.length,
          truncated: role.truncated,
          scoredPlayers: scoredByRole.get(role.position) ?? 0,
        }
      : {
          position: role.position,
          status: role.status,
          reason: role.reason,
          searchedBy: [],
          eligiblePlayers: 0,
          pooledPlayers: 0,
          truncated: false,
          scoredPlayers: 0,
        },
  );
}

type SearchedRole = Extract<
  RecruitmentPool['roles'][number],
  { status: 'searched' }
>;

const searchedRoles = (pool: RecruitmentPool): SearchedRole[] =>
  pool.roles.filter((role) => role.status === 'searched');

const truncatedRoles = (pool: RecruitmentPool): SearchedRole[] =>
  searchedRoles(pool).filter((role) => role.truncated);

function scopeStatement(pool: RecruitmentPool): string {
  if (searchedRoles(pool).length === 0) {
    return 'No recruitment role was searched, so no player was considered.';
  }

  const criteria = `an observed start in an identified position and at least ${pool.minMinutes} observed minutes in the recruitment scope`;

  return truncatedRoles(pool).length > 0
    ? `The ranking covers the ${pool.candidates.length} players retrieved into bounded pools of at most ${pool.limitPerRole} per role, not every player with ${criteria}. It is the best of those pools, and a higher-scoring player may be outside them.`
    : `The ranking covers every player found with ${criteria}.`;
}

function truncationStatement(pool: RecruitmentPool): string {
  return truncatedRoles(pool)
    .map(
      (role) =>
        `${role.playerIds.length} of ${role.eligiblePlayers} eligible players were considered for ${positionLabel(role.position)}.`,
    )
    .join(' ');
}

// --- Shortfall ---------------------------------------------------------------

/** Never empty when there is a shortfall. */
function shortfallCauses({
  criteria,
  club,
  analysis,
  pool,
  evaluation,
  selection: { excluded },
}: ReportInput): ShortfallCause[] {
  if (club.status !== 'available') {
    return [
      {
        code: 'no_club_evidence',
        statement:
          club.status === 'unknown_club'
            ? 'The recruiting club is not in the ingested data, so its needs cannot be identified.'
            : 'The recruiting club has no ingested match in the requested scope, so its needs cannot be identified.',
      },
    ];
  }

  if (analysis.squadNeeds.length === 0) {
    return [
      {
        code: 'no_identified_need',
        statement:
          'The club analysis identified no squad need, so no recruitment role was searched.',
      },
    ];
  }

  const unsupported = pool.roles.filter(
    (role) => role.status === 'unsupported',
  );
  const considered = pool.candidates.length - evaluation.observedInOwnSquad;
  const joined = excluded.already_at_recruiting_club;
  const lent = excluded.on_loan_from_recruiting_club;
  const byClub = excluded.excluded_selling_club;
  const byFee = excluded.above_fee_cap;
  const causes: (ShortfallCause | false)[] = [
    unsupported.length > 0 && {
      code: 'unsupported_position',
      statement: `No candidate can be scored for: ${unsupported.map((role) => `${positionLabel(role.position)} (${role.reason})`).join('; ')}.`,
    },
    searchedRoles(pool).length > 0 &&
      considered < criteria.recommendationCount && {
        code: 'few_candidates_found',
        statement: `The searches found ${considered} players outside the club's own squad who meet the criteria.`,
      },
    evaluation.unscorable > 0 && {
      code: 'insufficient_football_evidence',
      statement: `${evaluation.unscorable} of the players considered lack the match evidence that a suitability score needs.`,
    },
    joined > 0 && {
      code: 'already_at_club',
      statement: `${joined} of the players with enough football evidence ${joined === 1 ? 'is' : 'are'} documented as having already moved to the recruiting club, without a later observed appearance elsewhere in the requested season.`,
    },
    lent > 0 && {
      code: 'on_loan_from_club',
      statement: `${lent} of the players with enough football evidence ${lent === 1 ? 'is' : 'are'} documented as signed by the recruiting club and lent out this season. No end date is held for a loan, so whether ${lent === 1 ? 'it is' : 'they are'} still running is not confirmed.`,
    },
    byClub + byFee > 0 && {
      code: 'policy_exclusion',
      statement:
        [
          `The requested recruitment policy excluded ${byClub + byFee} players who had enough football evidence:`,
          [
            byClub > 0 && `${byClub} last observed at an excluded selling club`,
            byFee > 0 &&
              `${byFee} with a fee estimate wholly above the strict maximum`,
          ]
            .filter(Boolean)
            .join(' and '),
        ].join(' ') + '.',
    },
    truncatedRoles(pool).length > 0 && {
      code: 'pool_truncated',
      statement: `Further eligible players were not assessed. ${truncationStatement(pool)}`,
    },
  ];

  return causes
    .filter((cause) => cause !== false)
    .map((cause) => ({ ...cause, statement: bounded(cause.statement) }));
}

/** Gaps in the football evidence only: an exclusion is none. */
function missingEvidence(
  reported: readonly string[],
  causes: readonly ShortfallCause[],
): string[] {
  const found = causes
    .filter(({ code }) =>
      [
        'unsupported_position',
        'few_candidates_found',
        'insufficient_football_evidence',
      ].includes(code),
    )
    .map((cause) => cause.statement);

  return [...found, ...reported].slice(
    0,
    TRANSFER_ANALYSIS_LIMITS.maxListEntries,
  );
}

// --- Coverage ----------------------------------------------------------------

function dataCoverage(
  club: ClubEvidence,
  pool: RecruitmentPool,
): TransferAnalysisCoverage {
  const analysed = club.status === 'available' ? club : null;
  const recruitment = pool.dataCoverage;
  const kickoffs = [
    analysed?.tactical.matches.earliestKickoffAt,
    analysed?.tactical.matches.latestKickoffAt,
    recruitment?.earliestKickoffAt,
    recruitment?.latestKickoffAt,
  ]
    .filter((date) => date instanceof Date)
    .map((date) => date.getTime());

  return {
    targetClubMatches: analysed?.tactical.coverage.ingestedMatches ?? 0,
    targetClubMatchesWithAdvancedStatistics:
      analysed?.tactical.coverage.matchesWithAdvancedStatistics ?? 0,
    targetClubMatchesWithLineups:
      analysed?.squad.coverage.matchesWithLineups ?? 0,
    recruitmentMatches: recruitment?.matchesInScope ?? 0,
    candidatesConsidered: pool.candidates.length,
    earliestKickoffDate: kickoffs.length
      ? isoDate(new Date(Math.min(...kickoffs)))
      : null,
    latestKickoffDate: kickoffs.length
      ? isoDate(new Date(Math.max(...kickoffs)))
      : null,
  };
}

// --- Limitations -------------------------------------------------------------

function limitations(
  club: ClubEvidence,
  pool: RecruitmentPool,
  selected: readonly RankedPlayer[],
): TransferAnalysisLimitation[] {
  const conditional: [
    TransferAnalysisLimitation['code'],
    (string | null | false)[],
  ][] = [
    ['target_club_data_incomplete', targetClubGaps(club)],
    ['recruitment_data_incomplete', recruitmentGaps(pool.dataCoverage)],
    ['small_sample', smallSamples(club, pool.dataCoverage, selected)],
    ['partial_metric_coverage', partialCoverage(club, selected)],
    [
      'ambiguous_club_evidence',
      [
        selected.some(
          ({ candidate }) =>
            candidate.mostRecentObservedClub.status === 'ambiguous',
        ) &&
          'At least one recommended player has several clubs at their latest observed kick-off; no current club is chosen.',
        pool.excludedWithAmbiguousClubEvidence > 0 &&
          'Some players were left out of the search because the recruiting club is one of several clubs at their latest observed kick-off.',
      ],
    ],
    [
      'provisional_position_mapping',
      [
        club.status === 'available' &&
          'Positions are observed starting slots, mapped with a provisional table. They are not natural or registered positions.',
      ],
    ],
    [
      'heuristic_suitability_scores',
      [
        selected.length > 0 &&
          'Suitability scores measure how closely observed output matches uncalibrated, heuristic role profiles. They are not probabilities of success.',
        selected.length > 0 &&
          'Scores of different roles come from different profiles, and scores of different leagues are not adjusted for the level of play, so relative ranks across them are an ordering convention, not a comparison of quality.',
      ],
    ],
    ['feasibility_assessed_separately', feasibilityCaveats(selected)],
    [
      'candidate_pool_truncated',
      [
        truncatedRoles(pool).length > 0 &&
          `${truncationStatement(pool)} The recommendations are the best of the players considered, not of every eligible player.`,
      ],
    ],
    ['configured_recruitment_preference', preferenceCaveats(selected)],
  ];

  return [
    {
      code: 'observed_performance_only',
      message:
        'Everything here describes observed performance in locally ingested matches. Observed clubs do not establish current registration.',
    },
    {
      code: 'no_contract_wage_valuation_or_availability_data',
      message: recordedEvidenceMessage(selected),
    },
    {
      code: 'ingested_matches_not_full_season',
      message:
        'Only ingested matches are covered, which need not be the whole season or every competition.',
    },
    ...conditional.flatMap(([code, parts]) => {
      const message = parts.filter((part) => part).join(' ');

      return message ? [{ code, message: bounded(message) }] : [];
    }),
  ];
}

function recordedEvidenceMessage(selected: readonly RankedPlayer[]): string {
  const quoted = [
    quotesRecruitmentEvidence(selected) &&
      'Fee estimates and reports quoted under feasibility come from separately recorded sources.',
    selected.some(({ preference }) => preference.age.evidence.length > 0) &&
      'Ages are calculated from separately recorded dates of birth.',
  ].filter((part) => part !== false);

  return quoted.length > 0
    ? `The match data holds no contract, wage, age, valuation, injury or transfer availability information, and none is inferred. ${quoted.join(' ')}`
    : 'No contract, wage, age, valuation, injury or transfer availability data is held, and none is inferred.';
}

/** Said once for the list, and only where a profile could adjust it. */
function preferenceCaveats(
  selected: readonly RankedPlayer[],
): (string | false)[] {
  const preference = selected.at(0)?.preference;

  if (!preference?.profile?.enabled) {
    return [];
  }

  const unknown = selected
    .filter((item) => item.preference.age.status === 'unknown')
    .map((item) => item.candidate.name)
    .join(', ');

  return [
    `The order within each tier is adjusted by at most ${preference.adjustment.limitPoints} points either way for the configured profile "${preference.profile.name}".`,
    ...preference.limitations,
    unknown !== '' && `Age unknown, and so not adjusted: ${unknown}.`,
  ];
}

/** What the tiers rest on, and whom they concern. */
function feasibilityCaveats(
  selected: readonly RankedPlayer[],
): (string | false)[] {
  const named = (tier: RankingTier) =>
    selected
      .filter((item) => item.ranking.tier === tier)
      .map((item) => item.candidate.name)
      .join(', ');
  const review = named('needs_review');
  const adverse = named('documented_adverse_signals');

  return [
    selected.length > 0 &&
      'Feasibility is assessed by the application from recorded evidence, and orders the recommendations into priority tiers without changing any suitability score. A player without an identified barrier is not thereby a feasible transfer: evidence that is not held is unknown.',
    review !== '' && `Needs review: ${review}.`,
    adverse !== '' && `Adverse signals are documented for: ${adverse}.`,
  ];
}

function quotesRecruitmentEvidence(selected: readonly RankedPlayer[]): boolean {
  return selected.some(({ feasibility }) =>
    [
      feasibility.fee,
      feasibility.signals.rivalry,
      feasibility.signals.recentTransfer,
      feasibility.signals.availability,
      feasibility.signals.reputation,
    ].some(({ evidence }) => evidence.length > 0),
  );
}

function targetClubGaps(club: ClubEvidence): (string | false)[] {
  if (club.status === 'unknown_club') {
    return ['The club is not in the ingested data.'];
  }

  if (club.status !== 'available') {
    return ['The club has no ingested match in the requested scope.'];
  }

  const { tactical, squad } = club;
  const total = tactical.coverage.ingestedMatches;

  return [
    gap('club matches', 'advanced statistics', {
      covered: tactical.coverage.matchesWithAdvancedStatistics,
      total,
    }),
    gap('club matches', 'a reported formation', {
      covered: tactical.formations.matchesWithFormation,
      total,
    }),
    gap('club matches', 'line-ups', {
      covered: squad.coverage.matchesWithLineups,
      total,
    }),
    gap('club matches', 'player statistics', {
      covered: squad.coverage.matchesWithPlayerStatistics,
      total,
    }),
  ];
}

function recruitmentGaps(
  coverage: SearchDataCoverage | null,
): (string | false)[] {
  if (!coverage) {
    return [
      'No candidate search was made, so recruitment matches and candidates were not counted.',
    ];
  }

  const { leagues, matchesInScope, requestedLeaguesWithoutMatches } = coverage;
  const covered = (
    field:
      | 'matchesWithPlayerStatistics'
      | 'matchesWithAdvancedStatistics'
      | 'matchesWithLineups',
  ) => ({
    covered: leagues.reduce((sum, league) => sum + league[field], 0),
    total: matchesInScope,
  });

  return [
    matchesInScope === 0 &&
      'No ingested match is in the requested recruitment scope.',
    requestedLeaguesWithoutMatches.length > 0 &&
      `Requested leagues without ingested matches: ${requestedLeaguesWithoutMatches.join(', ')}.`,
    gap(
      'recruitment matches',
      'player statistics',
      covered('matchesWithPlayerStatistics'),
    ),
    gap(
      'recruitment matches',
      'advanced statistics',
      covered('matchesWithAdvancedStatistics'),
    ),
    gap('recruitment matches', 'line-ups', covered('matchesWithLineups')),
  ];
}

function gap(
  matches: string,
  data: string,
  { covered, total }: { covered: number; total: number },
): string | false {
  return covered < total && `${covered} of ${total} ${matches} have ${data}.`;
}

function smallSamples(
  club: ClubEvidence,
  coverage: SearchDataCoverage | null,
  selected: readonly RankedPlayer[],
): (string | false)[] {
  const clubMatches =
    club.status === 'available' ? club.tactical.coverage.ingestedMatches : 0;
  const recruitmentMatches = coverage?.matchesInScope ?? 0;
  const few = (count: number) => count > 0 && count < SMALL_SAMPLE_MATCHES;
  const thin = selected.filter(
    ({ scored }) => scored.evidenceConfidence.volumeLevel === 'low',
  );

  return [
    few(clubMatches) &&
      `The club analysis rests on ${clubMatches} ingested matches.`,
    few(recruitmentMatches) &&
      `The candidate search rests on ${recruitmentMatches} ingested matches.`,
    thin.length > 0 &&
      `Few observed appearances or minutes: ${thin.map(({ candidate }) => candidate.name).join(', ')}.`,
  ];
}

function partialCoverage(
  club: ClubEvidence,
  selected: readonly RankedPlayer[],
): (string | false)[] {
  const partial =
    club.status === 'available'
      ? club.tactical.coverage.partialMetrics.length
      : 0;
  const players = selected.filter(({ candidate, scored }) =>
    scored.components.some(
      (item) =>
        item.kind === 'metric' && item.basedOn < candidate.appearances.matches,
    ),
  );

  return [
    partial > 0 &&
      `Team metrics missing from some of the club's matches with advanced statistics: ${partial}.`,
    players.length > 0 &&
      `Some scored metrics do not cover every appearance of: ${players.map(({ candidate }) => candidate.name).join(', ')}.`,
  ];
}

// --- Helpers -----------------------------------------------------------------

function bounded(text: string): string {
  const max = TRANSFER_ANALYSIS_LIMITS.maxTextLength;

  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The UTC date, YYYY-MM-DD. */
function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
