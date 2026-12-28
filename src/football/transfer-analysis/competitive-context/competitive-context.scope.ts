import type { TransferCandidate } from '../../recruitment/transfer-candidate.dto.js';
import type {
  ObservedClubReference,
  TransferAnalysisCriteria,
} from '../transfer-analysis.dto.js';
import type { AvailableClubEvidence } from '../transfer-analysis.evidence.js';

/*
 * Which club, in which league, the competitive context is about. Pure: reads
 * only evidence already retrieved. Nothing is guessed: a club or league that
 * is not unambiguous stays unresolved.
 */

export type ClubLeagueScope =
  | {
      status: 'resolved';
      club: ObservedClubReference;
      league: { leagueId: string; name: string | null };
    }
  | { status: 'ambiguous_club' }
  | { status: 'ambiguous_league'; club: ObservedClubReference };

/** The requested league, or else the only one the club was observed in. */
export function targetClubScope(
  criteria: TransferAnalysisCriteria,
  { tactical }: AvailableClubEvidence,
): ClubLeagueScope {
  const club = { clubId: tactical.club.clubId, name: tactical.club.name };
  const leagueIds =
    criteria.leagueId === null
      ? tactical.matches.leagueIds
      : [criteria.leagueId];

  return leagueIds.length === 1
    ? {
        status: 'resolved',
        club,
        league: { leagueId: leagueIds[0], name: null },
      }
    : { status: 'ambiguous_league', club };
}

/** The most recent observed club, in the league of that same appearance. */
export function candidateClubScope({
  mostRecentObservedClub: recent,
}: Pick<TransferCandidate, 'mostRecentObservedClub'>): ClubLeagueScope {
  if (recent.status !== 'observed' || !recent.club) {
    return { status: 'ambiguous_club' };
  }

  const club = { clubId: recent.club.clubId, name: recent.club.name };
  const leagues = new Map(
    recent.evidence.map(({ leagueId, leagueName }) => [leagueId, leagueName]),
  );
  const [league] = leagues;

  return leagues.size === 1
    ? {
        status: 'resolved',
        club,
        league: { leagueId: league[0], name: league[1] },
      }
    : { status: 'ambiguous_league', club };
}

/**
 * The distinct leagues whose standings are needed to compare the recruiting
 * club with every one of the candidates. Empty without candidates.
 */
export function competitiveContextLeagueIds(
  criteria: TransferAnalysisCriteria,
  club: AvailableClubEvidence,
  candidates: readonly Pick<TransferCandidate, 'mostRecentObservedClub'>[],
): string[] {
  if (candidates.length === 0) {
    return [];
  }

  const scopes = [
    targetClubScope(criteria, club),
    ...candidates.map(candidateClubScope),
  ];

  return [
    ...new Set(
      scopes.flatMap((scope) =>
        scope.status === 'resolved' ? [scope.league.leagueId] : [],
      ),
    ),
  ];
}
