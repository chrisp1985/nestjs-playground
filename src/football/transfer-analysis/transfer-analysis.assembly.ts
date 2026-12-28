import type {
  ObservedClub,
  TransferCandidate,
  TransferCandidateSearchResult,
} from '../recruitment/transfer-candidate.dto.js';
import { SMALL_SAMPLE_MATCHES } from '../recruitment/transfer-candidate.service.js';
import type { ObservedPosition } from '../squad/position-mapping.js';
import type { CompetitiveContextAssessmentService } from './competitive-context/competitive-context-assessment.service.js';
import type { RecommendationCompetitiveContext } from './competitive-context/competitive-context.dto.js';
import {
  candidateClubScope,
  targetClubScope,
} from './competitive-context/competitive-context.scope.js';
import type { TransferFeasibilityService } from './feasibility/transfer-feasibility.service.js';
import type { RecruitmentEvidence } from './recruitment-evidence/recruitment-evidence.service.js';
import type { LeagueStandingsEvidence } from './competitive-context/league-standings-evidence.service.js';
import type { PolicyStatus } from './feasibility/transfer-feasibility.dto.js';
import { readPerformanceStatistic } from './performance-statistics.js';
import { scoringProfileFor } from './scoring/suitability-profiles.js';
import type {
  ScoredCandidate,
  SuitabilityScoringService,
} from './scoring/suitability-scoring.service.js';
import type {
  DraftCandidate,
  DraftObservation,
  TransferAnalysisDraft,
} from './transfer-analysis-draft.dto.js';
import {
  CONFIDENCE_LEVELS,
  type PerformanceStatistic,
  type TransferAnalysisCoverage,
  type TransferAnalysisCriteria,
  type TransferAnalysisLimitation,
  type TransferAnalysisResult,
  type TransferRecommendation,
} from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';
import {
  allSearches,
  collectClubEvidence,
  mentionsName,
  qualifyingSearches,
  resolveReferences,
  unexpectedFailures,
  verifyCandidate,
  type AgentRunEvidence,
  type CandidateExclusion,
  type ClubEvidence,
} from './transfer-analysis.evidence.js';
import { TRANSFER_ANALYSIS_LIMITS } from './transfer-analysis.validation.js';

/*
 * Builds a TransferAnalysisResult from a validated draft and the evidence of
 * the run that produced it. Pure and deterministic. The draft contributes
 * judgement and prose; every figure, name, score and count comes from the
 * original service results or is calculated here. League standings and
 * recruitment evidence are read by the caller beforehand.
 *
 * The caller validates the result with parseTransferAnalysisResult.
 */

export interface AssemblyInput {
  criteria: TransferAnalysisCriteria;
  draft: TransferAnalysisDraft;
  run: AgentRunEvidence;
  scoring: Pick<SuitabilityScoringService, 'score'>;
  /** Standings of the leagues given by competitiveContextLeagueIds. */
  standings: LeagueStandingsEvidence;
  competitiveContext: Pick<CompetitiveContextAssessmentService, 'assess'>;
  /** About the players and clubs given by recruitmentEvidenceQuery. */
  recruitmentEvidence: RecruitmentEvidence;
  feasibility: Pick<TransferFeasibilityService, 'assess'>;
}

/** A proposal that was verified and scored. */
export interface EligibleCandidate {
  proposal: DraftCandidate;
  candidate: TransferCandidate;
  scored: ScoredCandidate;
}

export function assembleTransferAnalysis({
  criteria,
  draft,
  run,
  scoring,
  standings,
  competitiveContext,
  recruitmentEvidence,
  feasibility,
}: AssemblyInput): TransferAnalysisResult {
  const club = collectClubEvidence(criteria, run);
  const searches = qualifyingSearches(criteria, run);
  const { tacticalAssessment, squadNeeds } = verifyAnalysis(draft, club);
  const { eligible, excluded } = evaluateCandidates(
    draft,
    criteria,
    club,
    run,
    scoring,
  );
  const selected = eligible
    .toSorted(compareCandidates)
    .slice(0, criteria.recommendationCount);

  if (selected.length < criteria.recommendationCount) {
    checkShortfallIsGenuine(draft, club, searches, selected, excluded, run);
  }

  checkSummary(draft, run, selected);

  // After selection, so that neither the context nor the feasibility can
  // influence it.
  const contextOf = (candidate: TransferCandidate) =>
    club.status === 'available'
      ? competitiveContext.assess({
          season: criteria.season,
          target: targetClubScope(criteria, club),
          candidate: candidateClubScope(candidate),
          standings,
        })
      : undefined;
  const recommendations = selected.map((item, index) => {
    const recommended = recommendation(item, index, contextOf(item.candidate));

    return club.status === 'available'
      ? {
          ...recommended,
          feasibility: feasibility.assess({
            policy: criteria.recruitmentPolicy,
            targetClub: {
              clubId: club.tactical.club.clubId,
              name: club.tactical.club.name,
            },
            player: recommended.player,
            observedClub: recommended.mostRecentObservedClub,
            competitiveContext: recommended.competitiveContext,
            evidence: recruitmentEvidence,
          }),
        }
      : recommended;
  });
  const provided = recommendations.length;

  return {
    outcome: provided > 0 ? 'recommendations' : 'insufficient_evidence',
    criteria,
    executiveSummary: draft.executiveSummary,
    tacticalAssessment,
    squadNeeds,
    recommendations,
    shortfall:
      provided < criteria.recommendationCount
        ? {
            requested: criteria.recommendationCount,
            provided,
            reason: shortfallReason(draft, excluded),
          }
        : null,
    missingEvidence: missingEvidence(draft, excluded, provided, criteria),
    dataCoverage: dataCoverage(club, searches),
    limitations: limitations(club, searches, selected, recommendations),
  };
}

// --- Tactical assessment and squad needs -------------------------------------

function verifyAnalysis(
  draft: TransferAnalysisDraft,
  club: ClubEvidence,
): Pick<TransferAnalysisResult, 'tacticalAssessment' | 'squadNeeds'> {
  const { status, summary, characteristics, limitations } =
    draft.tacticalAssessment;

  if (club.status !== 'available') {
    if (
      characteristics.length +
        limitations.length +
        draft.squadNeeds.length +
        draft.candidates.length >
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

// --- Candidates --------------------------------------------------------------

function evaluateCandidates(
  draft: TransferAnalysisDraft,
  criteria: TransferAnalysisCriteria,
  club: ClubEvidence,
  run: AgentRunEvidence,
  scoring: AssemblyInput['scoring'],
): { eligible: EligibleCandidate[]; excluded: CandidateExclusion[] } {
  const eligible: EligibleCandidate[] = [];
  const excluded: CandidateExclusion[] = [];

  if (club.status !== 'available') {
    return { eligible, excluded };
  }

  const invented: string[] = [];

  for (const proposal of draft.candidates) {
    const verification = verifyCandidate(proposal, criteria, club, run);

    if (verification.status === 'invented') {
      invented.push(proposal.playerId);
    } else if (verification.status === 'excluded') {
      excluded.push(verification.exclusion);
    } else {
      const { candidate } = verification;
      const scored = scoring.score({
        ...candidate,
        role: proposal.role.position,
      });

      if (scored.status === 'scored') {
        eligible.push({ proposal, candidate, scored });
      } else {
        excluded.push({
          kind: 'evidence',
          playerId: candidate.playerId,
          name: candidate.name,
          reason:
            scored.status === 'unsupported_position'
              ? scored.reason
              : scored.reasons.join(' '),
        });
      }
    }
  }

  // One made-up player discredits the whole draft, not just that proposal.
  if (invented.length > 0) {
    throw new TransferAnalysisFailedError(
      'unverifiable_output',
      invented.map((id) => `candidate ${id} was not returned by any search`),
    );
  }

  return { eligible, excluded };
}

/**
 * Ranking: suitability score, highest first. Ties, in order: higher evidence
 * confidence, more observed minutes, then player id (by code unit), so equal
 * evidence always gives the same order whatever order the draft used.
 *
 * Each score measures closeness to the heuristic profile of the candidate's
 * own role. Comparing scores across roles gives a reproducible order, not a
 * finding that one player would contribute more than another; results say so
 * in the heuristic_suitability_scores limitation.
 */
export function compareCandidates(
  a: EligibleCandidate,
  b: EligibleCandidate,
): number {
  const confidence = ({ scored }: EligibleCandidate) =>
    CONFIDENCE_LEVELS.indexOf(scored.evidenceConfidence.level);
  const minutes = ({ candidate }: EligibleCandidate) =>
    candidate.appearances.minutesPlayed.total ?? 0;
  const [left, right] = [a.candidate.playerId, b.candidate.playerId];

  return (
    b.scored.suitability.score - a.scored.suitability.score ||
    // CONFIDENCE_LEVELS is listed from high to low.
    confidence(a) - confidence(b) ||
    minutes(b) - minutes(a) ||
    (left < right ? -1 : left > right ? 1 : 0)
  );
}

function recommendation(
  { proposal, candidate, scored }: EligibleCandidate,
  index: number,
  competitiveContext: RecommendationCompetitiveContext | undefined,
): TransferRecommendation {
  const recent = candidate.mostRecentObservedClub;
  const clubReference = ({ clubId, name }: ObservedClub) => ({ clubId, name });
  const { leagueId, leagueName } = candidate.mostRecentAppearanceInScope;

  return {
    rank: index + 1,
    player: { playerId: candidate.playerId, name: candidate.name },
    mostRecentObservedClub: {
      status: recent.status,
      club: recent.club && clubReference(recent.club),
      clubs: recent.clubs.map(clubReference),
      lastAppearanceDate: isoDate(recent.lastAppearanceAt),
    },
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
    role: proposal.role,
    suitability: scored.suitability,
    evidenceConfidence: {
      level: scored.evidenceConfidence.level,
      rationale: scored.evidenceConfidence.rationale,
    },
    statistics: candidateStatistics(proposal, candidate, scored),
    explanation: proposal.explanation,
    strengths: proposal.strengths,
    risks: proposal.risks,
    uncertainties: proposal.uncertainties,
    ...(competitiveContext && { competitiveContext }),
  };
}

/** Everything the score used, then the further metrics the draft named. */
function candidateStatistics(
  proposal: DraftCandidate,
  candidate: TransferCandidate,
  scored: ScoredCandidate,
): PerformanceStatistic[] {
  const included = new Set(scored.statistics.map((item) => item.metric));

  return [
    ...scored.statistics,
    ...proposal.relevantMetrics
      .filter((metric) => !included.has(metric))
      .map((metric) => readPerformanceStatistic(metric, candidate)),
  ];
}

// --- Shortfall ---------------------------------------------------------------

/**
 * Fewer recommendations than requested are a football finding only if the
 * agent did look and its tools worked. Otherwise the analysis fails, instead
 * of reporting missing work as missing evidence.
 */
function checkShortfallIsGenuine(
  draft: TransferAnalysisDraft,
  club: ClubEvidence,
  searches: readonly TransferCandidateSearchResult[],
  selected: readonly EligibleCandidate[],
  excluded: readonly CandidateExclusion[],
  run: AgentRunEvidence,
): void {
  if (club.status !== 'available') {
    return;
  }

  const failures = unexpectedFailures(run);

  if (failures.length > 0) {
    throw new TransferAnalysisFailedError(
      'tool_failure',
      failures.map((item) => `${item.toolName} failed`),
    );
  }

  const searchable = draft.squadNeeds.some(
    (need) => scoringProfileFor(need.position).status === 'supported',
  );

  if (searches.length === 0 && searchable) {
    throw new TransferAnalysisFailedError('unverifiable_output', [
      'no candidate search used the requested season, recruitment leagues and club exclusion',
    ]);
  }

  if (
    selected.length === 0 &&
    excluded.length > 0 &&
    excluded.every((item) => item.kind === 'proposal')
  ) {
    throw new TransferAnalysisFailedError(
      'unverifiable_output',
      excluded.map((item) => `candidate ${item.playerId}: ${item.reason}`),
    );
  }
}

/** The summary must not promote a candidate who is not in the report. */
function checkSummary(
  draft: TransferAnalysisDraft,
  run: AgentRunEvidence,
  selected: readonly EligibleCandidate[],
): void {
  const reported = new Set(selected.map((item) => item.candidate.playerId));
  const names = candidateNames(run);
  const issues = draft.candidates
    .filter(
      ({ playerId }) =>
        !reported.has(playerId) &&
        mentionsName(draft.executiveSummary, names.get(playerId) ?? ''),
    )
    .map(
      ({ playerId }) =>
        `executiveSummary names candidate ${playerId}, who is not recommended`,
    );

  if (issues.length > 0) {
    throw new TransferAnalysisFailedError('unverifiable_output', issues);
  }
}

function shortfallReason(
  draft: TransferAnalysisDraft,
  excluded: readonly CandidateExclusion[],
): string {
  const exclusions = excluded.map(describeExclusion).join(' ');

  return bounded(
    [
      draft.shortfallReason,
      excluded.length > 0
        ? `${excluded.length} of ${draft.candidates.length} proposed candidates did not pass verification or scoring. ${exclusions}`
        : null,
    ]
      .filter((item) => item !== null)
      .join(' '),
  );
}

/** Evidence gaps found here come first, then those the draft reported. */
function missingEvidence(
  draft: TransferAnalysisDraft,
  excluded: readonly CandidateExclusion[],
  provided: number,
  criteria: TransferAnalysisCriteria,
): string[] {
  const found =
    provided < criteria.recommendationCount
      ? excluded
          .filter((item) => item.kind === 'evidence')
          .map((item) => bounded(describeExclusion(item)))
      : [];

  return [...found, ...draft.missingEvidence].slice(
    0,
    TRANSFER_ANALYSIS_LIMITS.maxListEntries,
  );
}

function describeExclusion({ name, reason }: CandidateExclusion): string {
  return `${name}: ${reason}${reason.endsWith('.') ? '' : '.'}`;
}

// --- Coverage ----------------------------------------------------------------

function dataCoverage(
  club: ClubEvidence,
  searches: readonly TransferCandidateSearchResult[],
): TransferAnalysisCoverage {
  const analysed = club.status === 'available' ? club : null;
  // Qualifying searches share one scope, so any of them describes it.
  const recruitment = searches.at(-1)?.dataCoverage;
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
    candidatesConsidered: new Set(
      searches.flatMap((search) =>
        search.candidates.map((item) => item.playerId),
      ),
    ).size,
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
  searches: readonly TransferCandidateSearchResult[],
  selected: readonly EligibleCandidate[],
  recommendations: readonly TransferRecommendation[],
): TransferAnalysisLimitation[] {
  const search = searches.at(-1) ?? null;
  const conditional: [
    TransferAnalysisLimitation['code'],
    (string | null | false)[],
  ][] = [
    ['target_club_data_incomplete', targetClubGaps(club)],
    ['recruitment_data_incomplete', recruitmentGaps(search)],
    ['small_sample', smallSamples(club, search, selected)],
    ['partial_metric_coverage', partialCoverage(club, selected)],
    [
      'ambiguous_club_evidence',
      [
        selected.some(
          ({ candidate }) =>
            candidate.mostRecentObservedClub.status === 'ambiguous',
        ) &&
          'At least one recommended player has several clubs at their latest observed kick-off; no current club is chosen.',
        (search?.exclusion?.excludedWithAmbiguousClubEvidence ?? 0) > 0 &&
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
        new Set(selected.map((item) => item.scored.profile.id)).size > 1 &&
          'Candidates for different roles are scored against different profiles, so their relative ranks are an ordering convention, not a comparison of quality.',
      ],
    ],
    ['feasibility_assessed_separately', feasibilityCaveats(recommendations)],
  ];

  return [
    {
      code: 'observed_performance_only',
      message:
        'Everything here describes observed performance in locally ingested matches. Observed clubs do not establish current registration.',
    },
    {
      code: 'no_contract_wage_valuation_or_availability_data',
      message: quotesRecruitmentEvidence(recommendations)
        ? 'The match data holds no contract, wage, age, valuation, injury or transfer availability information, and none is inferred. Fee estimates and reports quoted under feasibility come from separately recorded sources.'
        : 'No contract, wage, age, valuation, injury or transfer availability data is held, and none is inferred.',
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

/** Which recommendations the policy would exclude, and where to look. */
function feasibilityCaveats(
  recommendations: readonly TransferRecommendation[],
): (string | false)[] {
  const named = (status: PolicyStatus) =>
    recommendations
      .filter((item) => item.feasibility?.policy.status === status)
      .map((item) => item.player.name)
      .join(', ');
  const excluded = named('would_be_excluded');
  const review = named('needs_review');

  return [
    recommendations.length > 0 &&
      'Feasibility is assessed for each recommendation by the application, from recorded evidence. The executive summary and the explanations are written without it and are not a feasibility assessment.',
    recommendations.some((item) => item.feasibility?.policy.flags.length) &&
      'The recruitment policy did not influence selection or ranking.',
    excluded !== '' && `It would exclude: ${excluded}.`,
    review !== '' && `It needs review for: ${review}.`,
  ];
}

function quotesRecruitmentEvidence(
  recommendations: readonly TransferRecommendation[],
): boolean {
  return recommendations.some(
    ({ feasibility }) =>
      feasibility &&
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
  search: TransferCandidateSearchResult | null,
): (string | false)[] {
  if (!search) {
    return [
      'No candidate search was made, so recruitment matches and candidates were not counted.',
    ];
  }

  const { leagues, matchesInScope, requestedLeaguesWithoutMatches } =
    search.dataCoverage;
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
  search: TransferCandidateSearchResult | null,
  selected: readonly EligibleCandidate[],
): (string | false)[] {
  const clubMatches =
    club.status === 'available' ? club.tactical.coverage.ingestedMatches : 0;
  const recruitmentMatches = search?.dataCoverage.matchesInScope ?? 0;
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
  selected: readonly EligibleCandidate[],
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

function candidateNames(run: AgentRunEvidence): Map<string, string> {
  return new Map(
    allSearches(run).flatMap((search) =>
      search.candidates.map((item) => [item.playerId, item.name] as const),
    ),
  );
}

function bounded(text: string): string {
  const max = TRANSFER_ANALYSIS_LIMITS.maxTextLength;

  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The UTC date, YYYY-MM-DD. */
function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
