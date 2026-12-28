import { Injectable } from '@nestjs/common';
import {
  clubContextFrom,
  type CalculatedLeagueStandings,
  type ClubCompetitiveStanding,
} from '../../league-results/club-competitive-context.service.js';
import type {
  ClubCompetitiveEvidence,
  ClubStandingEvidence,
  CompetitiveComparison,
  CompetitiveEvidenceGap,
  LeagueResultsEvidence,
  RecommendationCompetitiveContext,
  SportingBarrier,
} from './competitive-context.dto.js';
import {
  compareStandings,
  evidenceAvailability,
  MIN_MATCHES_FOR_COMPARISON,
} from './competitive-context.rules.js';
import type { ClubLeagueScope } from './competitive-context.scope.js';
import type { LeagueStandingsEvidence } from './league-standings-evidence.service.js';

export interface CompetitiveContextInput {
  season: string;
  target: ClubLeagueScope;
  candidate: ClubLeagueScope;
  standings: LeagueStandingsEvidence;
}

type Role = 'target' | 'candidate';

const SUBJECT: Record<Role, string> = {
  target: 'The recruiting club',
  candidate: "The player's most recent observed club",
};

/**
 * Describes the sporting context of a potential move from calculated league
 * standings. Deterministic and free of I/O: the standings are gathered
 * beforehand (see LeagueStandingsEvidenceService).
 *
 * Plays no part in suitability or ranking.
 */
@Injectable()
export class CompetitiveContextAssessmentService {
  assess({
    season,
    target,
    candidate,
    standings,
  }: CompetitiveContextInput): RecommendationCompetitiveContext {
    const targetClub = clubEvidence(target, standings);
    const candidateClub = clubEvidence(candidate, standings);
    const comparison = compareClubs(targetClub, candidateClub);

    return {
      basis: 'calculated_from_results',
      season,
      evidenceAvailability: evidenceAvailability(targetClub, candidateClub),
      targetClub,
      candidateClub,
      comparison,
      sportingBarrier: sportingBarrier(comparison),
      limitations: limitations(targetClub, candidateClub, comparison, season),
    };
  }
}

// --- Club evidence -----------------------------------------------------------

function clubEvidence(
  scope: ClubLeagueScope,
  evidence: LeagueStandingsEvidence,
): ClubCompetitiveEvidence {
  if (scope.status !== 'resolved') {
    return unavailable(
      scope.status,
      scope.status === 'ambiguous_league' ? scope.club : null,
      null,
    );
  }

  const { club, league } = scope;
  const lookup = evidence.get(league.leagueId);

  if (lookup?.status !== 'found') {
    return unavailable(
      lookup?.status === 'not_stored' ? 'no_stored_results' : 'lookup_failed',
      club,
      league,
    );
  }

  const { standings } = lookup;
  const named = { leagueId: league.leagueId, name: standings.league.name };
  const coverage = resultsEvidence(standings);
  const standing = clubContextFrom(standings, club.clubId).club;

  return standing
    ? {
        status:
          standing.played >= MIN_MATCHES_FOR_COMPARISON
            ? 'available'
            : 'insufficient_coverage',
        reason: null,
        club: { ...club },
        league: named,
        standing: standingEvidence(standing),
        coverage,
      }
    : { ...unavailable('club_not_in_results', club, named), coverage };
}

function unavailable(
  reason: CompetitiveEvidenceGap,
  club: ClubCompetitiveEvidence['club'],
  league: ClubCompetitiveEvidence['league'],
): ClubCompetitiveEvidence {
  return {
    status: 'unavailable',
    reason,
    club: club && { ...club },
    league: league && { ...league },
    standing: null,
    coverage: null,
  };
}

function standingEvidence(
  standing: ClubCompetitiveStanding,
): ClubStandingEvidence {
  return {
    position: standing.position,
    sharesPosition: standing.sharesPosition,
    clubsInStandings: standing.clubsInStandings,
    played: standing.played,
    won: standing.won,
    drawn: standing.drawn,
    lost: standing.lost,
    points: standing.points,
    pointsPerGame: standing.pointsPerGame,
    goalDifference: standing.goalDifference,
    pointsBehindLeader: standing.pointsBehindLeader,
    matchesBehindMostPlayed: standing.matchesBehindMostPlayed,
  };
}

function resultsEvidence({
  coverage,
  snapshot,
}: CalculatedLeagueStandings): LeagueResultsEvidence {
  return {
    resultsCounted: coverage.resultsCounted,
    finishedMatchesExcluded:
      coverage.excludedMissingScore + coverage.excludedInvalidKickoff,
    earliestResultDate:
      coverage.earliestKickoffAt && isoDate(coverage.earliestKickoffAt),
    latestResultDate:
      coverage.latestKickoffAt && isoDate(coverage.latestKickoffAt),
    fetchedDate: isoDate(snapshot.fetchedAt),
  };
}

// --- Comparison --------------------------------------------------------------

function compareClubs(
  target: ClubCompetitiveEvidence,
  candidate: ClubCompetitiveEvidence,
): CompetitiveComparison {
  if (!target.standing || !candidate.standing) {
    return {
      kind: 'not_compared',
      summary:
        'The clubs are not compared: a calculated standing is not available for both.',
    };
  }

  const standings = `${describeStanding(target)}; ${describeStanding(candidate)}.`;

  if (target.league!.leagueId !== candidate.league!.leagueId) {
    return {
      kind: 'cross_league',
      summary: `${standings} These are different leagues, so the positions and points are not compared.`,
    };
  }

  if (target.status !== 'available' || candidate.status !== 'available') {
    return {
      kind: 'not_compared',
      summary: `${standings} The clubs are not compared: at least one has played fewer than ${MIN_MATCHES_FOR_COMPARISON} counted matches.`,
    };
  }

  return {
    kind: 'same_league',
    ...compareStandings(target.standing, candidate.standing),
    summary: standings,
  };
}

function describeStanding({
  club,
  league,
  standing,
}: ClubCompetitiveEvidence): string {
  const { position, sharesPosition, clubsInStandings, played, pointsPerGame } =
    standing!;

  return `${club!.name}: ${sharesPosition ? 'joint ' : ''}position ${position} of ${clubsInStandings} in the calculated ${league!.name ?? league!.leagueId} standings, ${pointsPerGame.toFixed(2)} points per game from ${played} matches`;
}

function sportingBarrier(comparison: CompetitiveComparison): SportingBarrier {
  if (comparison.kind !== 'same_league') {
    return {
      status: 'not_assessed',
      statement:
        comparison.kind === 'cross_league'
          ? 'Not assessed: standings in different leagues are not directly comparable.'
          : 'Not assessed: there is not enough evidence to compare the clubs.',
    };
  }

  switch (comparison.performance) {
    case 'target_lower':
      return {
        status: 'possible',
        statement:
          "The recruiting club is performing below the player's most recent observed club in the same league, which is a possible sporting barrier. It does not show that the player is unwilling or unavailable.",
      };
    case 'target_higher':
      return notIndicated(
        "The recruiting club is performing above the player's most recent observed club in the same league.",
      );
    case 'level':
      return notIndicated('The clubs have the same points per game.');
    case 'mixed':
      return notIndicated(
        'League position and points per game point in opposite directions.',
      );
  }
}

function notIndicated(finding: string): SportingBarrier {
  return {
    status: 'not_indicated',
    statement: `${finding} The standings indicate no sporting barrier, which does not show that the player is willing or available.`,
  };
}

// --- Limitations -------------------------------------------------------------

function limitations(
  target: ClubCompetitiveEvidence,
  candidate: ClubCompetitiveEvidence,
  comparison: CompetitiveComparison,
  season: string,
): string[] {
  return [
    'Standings are calculated from stored match results. They are not official tables: points deductions, awarded matches and competition tie-breakers are not reflected.',
    'Standings show sporting results only. They do not establish financial feasibility, player interest or transfer availability.',
    ...clubLimitations('target', target, season),
    ...clubLimitations('candidate', candidate, season),
    ...leagueLimitations(target, candidate),
    ...(comparison.kind === 'cross_league'
      ? ['The relative strength of the two leagues is not assessed.']
      : []),
  ];
}

function clubLimitations(
  role: Role,
  { status, reason, club, league, standing }: ClubCompetitiveEvidence,
  season: string,
): string[] {
  if (reason !== null) {
    return [describeGap(role, reason, league, season)];
  }

  const { played, matchesBehindMostPlayed } = standing!;

  return [
    ...(status === 'insufficient_coverage'
      ? [
          `${club!.name} has only ${played} counted matches; at least ${MIN_MATCHES_FOR_COMPARISON} are needed for a comparison.`,
        ]
      : []),
    ...(matchesBehindMostPlayed > 0
      ? [
          `${club!.name} has played ${matchesBehindMostPlayed} fewer counted matches than the club with the most, so its position may understate its results.`,
        ]
      : []),
  ];
}

function describeGap(
  role: Role,
  reason: CompetitiveEvidenceGap,
  league: ClubCompetitiveEvidence['league'],
  season: string,
): string {
  const leagueName = league && (league.name ?? league.leagueId);

  switch (reason) {
    case 'ambiguous_club':
      return `${SUBJECT[role]} is ambiguous: several clubs share the latest observed kick-off, and none is chosen.`;
    case 'ambiguous_league':
      return `${SUBJECT[role]} was not observed in exactly one league, so no league standing is chosen.`;
    case 'no_stored_results':
      return `No results are stored for league ${leagueName} in ${season}; the league may be unknown or not yet ingested.`;
    case 'club_not_in_results':
      return `${SUBJECT[role]} has no result in the stored ${leagueName} results for ${season}.`;
    case 'lookup_failed':
      return `The stored results of league ${leagueName} could not be read. This is a technical failure, not a finding about the club.`;
  }
}

/** Once per league, however many of the clubs are in it. */
function leagueLimitations(
  ...clubs: readonly ClubCompetitiveEvidence[]
): string[] {
  const messages = clubs.flatMap(({ league, coverage }) =>
    league && coverage && coverage.finishedMatchesExcluded > 0
      ? [
          `${coverage.finishedMatchesExcluded} finished ${league.name ?? league.leagueId} matches are not counted, because their score or kick-off time is missing.`,
        ]
      : [],
  );

  return [...new Set(messages)];
}

/** The UTC date, YYYY-MM-DD. */
function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
