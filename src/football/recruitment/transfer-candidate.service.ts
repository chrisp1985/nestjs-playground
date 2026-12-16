import { Injectable } from '@nestjs/common';
import {
  classifySlots,
  groupBy,
  share,
  summarisePlayerPositions,
} from '../squad/position-frequencies.js';
import { POSITION_MAPPING_DESCRIPTION } from '../squad/position-mapping.js';
import { toPlayerStatisticsSections } from '../statistics/player-statistics.service.js';
import type {
  CandidateExclusionSummary,
  CandidatePositions,
  MostRecentObservedClub,
  ObservedAppearance,
  ObservedClub,
  SearchDataCoverage,
  SearchLimitation,
  TransferCandidate,
  TransferCandidateCriteria,
  TransferCandidateSearchRequest,
  TransferCandidateSearchResult,
} from './transfer-candidate.dto.js';
import type {
  CandidateRow,
  RecentAppearanceRow,
} from './transfer-candidate.query.js';
import {
  TransferCandidateRepository,
  type CandidateSearchEvidence,
} from './transfer-candidate.repository.js';
import {
  validateTransferCandidateSearch,
  type ValidatedTransferCandidateSearch,
} from './transfer-candidate.validation.js';

export { InvalidTransferCandidateSearchError } from './transfer-candidate.validation.js';

/** Below this many ingested matches in scope, samples are flagged as small. */
export const SMALL_SAMPLE_MATCHES = 10;

export const MOST_RECENT_CLUB_BASIS =
  'The club the player represented in their latest appearance in the locally ingested data for the season, in any league. It does not establish current registration.';

/**
 * A deterministic recruitment candidate search over locally ingested match
 * data: which players meet the given season, league, position, minutes and
 * metric criteria, in a stable order, with the evidence behind each.
 *
 * Reports observed performance only. It makes no suitability judgement and
 * no recommendation, and holds no contract, value, age or availability data;
 * assessing candidates is the responsibility of a later layer.
 */
@Injectable()
export class TransferCandidateService {
  constructor(private readonly repository: TransferCandidateRepository) {}

  /**
   * The request is validated at runtime (it may come from an LLM tool call);
   * throws InvalidTransferCandidateSearchError before any database work.
   */
  async searchCandidates(
    request: TransferCandidateSearchRequest,
  ): Promise<TransferCandidateSearchResult> {
    const search = validateTransferCandidateSearch(request);
    const evidence = await this.repository.search(search);

    return buildSearchResult(search, evidence);
  }
}

/** Assembles the result from the loaded evidence. Pure. */
export function buildSearchResult(
  search: ValidatedTransferCandidateSearch,
  evidence: CandidateSearchEvidence,
): TransferCandidateSearchResult {
  const { criteria } = search;
  const clubs = groupBy(evidence.clubs, (row) => row.playerId);
  const leagues = groupBy(evidence.leagues, (row) => row.playerId);
  const slots = groupBy(evidence.startingSlots, (row) => row.playerId);
  const recent = groupBy(evidence.recentAppearances, (row) => row.playerId);

  const candidates = evidence.search.candidates.map(
    (row): TransferCandidate => ({
      rank: row.rank,
      playerId: row.playerId,
      name: row.name,
      imageUrl: row.imageUrl,
      sortValue: { metric: criteria.sort.metric, value: row.sortValue },
      mostRecentObservedClub: mostRecentClub(
        row,
        recent.get(row.playerId) ?? [],
      ),
      mostRecentAppearanceInScope: mostRecentInScope(
        row,
        recent.get(row.playerId) ?? [],
      ),
      clubsInScope: (clubs.get(row.playerId) ?? []).map(
        ({ playerId: _playerId, ...club }) => club,
      ),
      leaguesInScope: (leagues.get(row.playerId) ?? []).map(
        ({ playerId: _playerId, ...league }) => league,
      ),
      positions: candidatePositions(
        criteria,
        classifySlots(slots.get(row.playerId) ?? []),
      ),
      ...toPlayerStatisticsSections(row.aggregate),
    }),
  );

  const dataCoverage = buildCoverage(criteria, evidence);
  const exclusion = buildExclusion(criteria, evidence);

  return {
    criteria,
    totalEligibleCandidates: evidence.search.totalEligible,
    returnedCandidates: candidates.length,
    exclusion,
    candidates,
    dataCoverage,
    dataNature: {
      source: 'locally_ingested_matches',
      observedPerformanceOnly: true,
      statement:
        'Observed performance in locally ingested matches. Not authoritative squad membership, registration, contract or availability data.',
    },
    positionMapping: POSITION_MAPPING_DESCRIPTION,
    limitations: buildLimitations(
      criteria,
      dataCoverage,
      exclusion,
      candidates,
      evidence.search.totalEligible,
    ),
  };
}

// --- Candidate parts ---------------------------------------------------------

function toAppearance(row: RecentAppearanceRow): ObservedAppearance {
  return {
    matchId: row.matchId,
    kickoffAt: row.kickoffAt,
    clubId: row.clubId,
    clubName: row.clubName,
    leagueId: row.leagueId,
    leagueName: row.leagueName,
    withinRecruitmentLeagues: row.withinRecruitmentLeagues,
  };
}

function mostRecentClub(
  candidate: CandidateRow,
  rows: readonly RecentAppearanceRow[],
): MostRecentObservedClub {
  const latest = rows.filter((row) => row.isLatestInSeason);

  if (latest.length === 0) {
    throw new Error(
      `No season appearance evidence for candidate "${candidate.playerId}"`,
    );
  }

  const clubs: ObservedClub[] = [
    ...new Map(
      latest.map((row) => [
        row.clubId,
        { clubId: row.clubId, name: row.clubName, imageUrl: row.clubImageUrl },
      ]),
    ).values(),
  ];
  const ambiguous = clubs.length > 1;

  return {
    status: ambiguous ? 'ambiguous' : 'observed',
    club: ambiguous ? null : clubs[0],
    clubs,
    lastAppearanceAt: latest[0].kickoffAt,
    evidence: latest.map(toAppearance),
    basis: MOST_RECENT_CLUB_BASIS,
  };
}

function mostRecentInScope(
  candidate: CandidateRow,
  rows: readonly RecentAppearanceRow[],
): ObservedAppearance {
  // Rows are ordered by kick-off (latest first), then club and match id.
  const latest = rows.find((row) => row.isLatestInScope);

  if (!latest) {
    throw new Error(
      `No in-scope appearance evidence for candidate "${candidate.playerId}"`,
    );
  }

  return toAppearance(latest);
}

function candidatePositions(
  criteria: TransferCandidateCriteria,
  slots: ReturnType<typeof classifySlots>,
): CandidatePositions {
  const summary = summarisePlayerPositions(slots);
  const known = [
    ...(summary.primary ? [summary.primary] : []),
    ...summary.secondary,
  ];

  return {
    ...summary,
    matchedRequestedPositions: (criteria.positions ?? []).flatMap(
      (position) => {
        const frequency = known.find((item) => item.position === position);

        return frequency
          ? [
              {
                position,
                starts: frequency.starts,
                shareOfStarts: share(frequency.starts, summary.lineupStarts),
                isPrimary: summary.primary?.position === position,
              },
            ]
          : [];
      },
    ),
  };
}

// --- Search-level parts ------------------------------------------------------

function buildCoverage(
  criteria: TransferCandidateCriteria,
  evidence: CandidateSearchEvidence,
): SearchDataCoverage {
  const leagues = evidence.leagueCoverage;
  const found = new Set(leagues.map((league) => league.leagueId));
  const earliest = leagues.map((league) => league.earliestKickoffAt.getTime());
  const latestKickoffs = leagues.map((league) =>
    league.latestKickoffAt.getTime(),
  );

  return {
    matchesInScope: leagues.reduce((sum, league) => sum + league.matches, 0),
    earliestKickoffAt: earliest.length ? new Date(Math.min(...earliest)) : null,
    latestKickoffAt: latestKickoffs.length
      ? new Date(Math.max(...latestKickoffs))
      : null,
    leagues: leagues.map(
      ({ earliestKickoffAt: _e, latestKickoffAt: _l, ...league }) => league,
    ),
    requestedLeaguesWithoutMatches: (criteria.leagueIds ?? []).filter(
      (leagueId) => !found.has(leagueId),
    ),
    playersWithAppearancesInScope: evidence.search.playersInScope,
  };
}

function buildExclusion(
  criteria: TransferCandidateCriteria,
  evidence: CandidateSearchEvidence,
): CandidateExclusionSummary | null {
  if (criteria.excludeClubId === null) {
    return null;
  }

  return {
    clubId: criteria.excludeClubId,
    clubName: evidence.excludedClub?.name ?? null,
    excludedCandidates: evidence.search.excludedByClub,
    excludedWithAmbiguousClubEvidence:
      evidence.search.excludedWithAmbiguousClubEvidence,
  };
}

export const STANDING_LIMITATIONS: readonly SearchLimitation[] = [
  {
    code: 'observed_performance_only',
    message:
      'Candidates and metrics come from locally ingested matches only. They describe observed performance, not authoritative squad membership, registration or contract status.',
  },
  {
    code: 'most_recent_club_not_registration',
    message:
      'The most recent observed club is the club represented in the latest ingested appearance in the season, in any ingested league. It does not establish current registration: transfers, loans or departures after that match, or in matches that were not ingested, are not visible.',
  },
  {
    code: 'no_unheld_attributes',
    message:
      'No contract, transfer value, wage, age, nationality, injury or availability data is held, and none is inferred.',
  },
  {
    code: 'no_suitability_judgement',
    message:
      'Candidates are filtered and ordered by the requested criteria only. No suitability score, assessment or recommendation is made.',
  },
  {
    code: 'positions_from_starting_slots',
    message:
      'Position filters and frequencies use starting formation slots only. Substitute appearances carry no position evidence, so a player used only from the bench cannot match a position filter.',
  },
  {
    code: 'provisional_position_mapping',
    message:
      'Position ids are mapped with a provisional table inferred from ingested matches, not an authoritative provider catalogue. Unrecognised ids are reported as unknown and never match a position filter.',
  },
  {
    code: 'missing_is_not_zero',
    message:
      'A metric that was not reported is missing, not zero: missing values never satisfy a metric filter and always sort last.',
  },
  {
    code: 'per90_eligibility',
    message:
      'Per-90 values use only appearances that reported the metric with positive minutes in its own minutes basis; check each metric’s coverage before comparing players with few appearances.',
  },
];

function buildLimitations(
  criteria: TransferCandidateCriteria,
  coverage: SearchDataCoverage,
  exclusion: CandidateExclusionSummary | null,
  candidates: readonly TransferCandidate[],
  totalEligible: number,
): SearchLimitation[] {
  const limitations = [...STANDING_LIMITATIONS];

  if (coverage.matchesInScope === 0) {
    limitations.push({
      code: 'no_ingested_matches',
      message: `No ingested matches are in scope for season ${criteria.season}${criteria.leagueIds ? ' and the requested leagues' : ''}, so no player can be a candidate.`,
    });
  } else if (coverage.matchesInScope < SMALL_SAMPLE_MATCHES) {
    limitations.push({
      code: 'small_sample',
      message: `Only ${coverage.matchesInScope} ingested matches are in scope; every aggregate rests on very few appearances.`,
    });
  }

  if (coverage.requestedLeaguesWithoutMatches.length > 0) {
    limitations.push({
      code: 'requested_leagues_without_matches',
      message: `No ingested matches in season ${criteria.season} for league(s) ${coverage.requestedLeaguesWithoutMatches.join(', ')}; players there cannot appear as candidates.`,
    });
  }

  const sum = (field: 'matchesWithAdvancedStatistics' | 'matchesWithLineups') =>
    coverage.leagues.reduce((total, league) => total + league[field], 0);
  const withoutAdvanced =
    coverage.matchesInScope - sum('matchesWithAdvancedStatistics');
  const withoutLineups = coverage.matchesInScope - sum('matchesWithLineups');

  if (withoutAdvanced > 0) {
    limitations.push({
      code: 'matches_without_advanced_statistics',
      message: `${withoutAdvanced} of ${coverage.matchesInScope} matches in scope have no advanced player statistics; advanced metrics are missing for them.`,
    });
  }

  if (withoutLineups > 0) {
    limitations.push({
      code: 'matches_without_lineups',
      message: `${withoutLineups} of ${coverage.matchesInScope} matches in scope have no line-ups; starts and positions in them are not observed.`,
    });
  }

  if (exclusion !== null && exclusion.clubName === null) {
    limitations.push({
      code: 'excluded_club_not_found',
      message: `Club ${exclusion.clubId} is not in the ingested data, so no player was excluded on its account.`,
    });
  }

  if (exclusion !== null && exclusion.excludedWithAmbiguousClubEvidence > 0) {
    limitations.push({
      code: 'ambiguous_club_evidence_excluded',
      message: `${exclusion.excludedWithAmbiguousClubEvidence} player(s) were excluded because the excluded club is one of several clubs at their latest appearance time; the evidence cannot tell which is the most recent.`,
    });
  }

  const ambiguous = candidates.filter(
    (candidate) => candidate.mostRecentObservedClub.status === 'ambiguous',
  ).length;

  if (ambiguous > 0) {
    limitations.push({
      code: 'ambiguous_most_recent_club',
      message: `${ambiguous} returned candidate(s) have more than one club at their latest appearance time; no most recent club is chosen for them.`,
    });
  }

  const unknownPositions = candidates.filter(
    (candidate) => candidate.positions.unknown !== null,
  ).length;

  if (unknownPositions > 0) {
    limitations.push({
      code: 'unknown_starting_positions',
      message: `${unknownPositions} returned candidate(s) have starts with no usable position id; those starts are reported as unknown.`,
    });
  }

  if (totalEligible === 0 && coverage.matchesInScope > 0) {
    limitations.push({
      code: 'no_matching_candidates',
      message: `None of the ${coverage.playersWithAppearancesInScope} players with appearances in scope met every criterion.`,
    });
  }

  return limitations;
}
