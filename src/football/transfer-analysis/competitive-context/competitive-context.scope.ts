import type { TransferCandidate } from '../../recruitment/transfer-candidate.dto.js';
import type { TransferAnalysisDraft } from '../transfer-analysis-draft.dto.js';
import type {
  ObservedClubReference,
  TransferAnalysisCriteria,
} from '../transfer-analysis.dto.js';
import {
  collectClubEvidence,
  qualifyingSearches,
  type AgentRunEvidence,
  type AvailableClubEvidence,
} from '../transfer-analysis.evidence.js';

/*
 * Which club, in which league, the competitive context is about. Pure: reads
 * only the run's verified evidence. Nothing is guessed: a club or league that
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
 * The distinct leagues whose standings the draft's candidates may need: a
 * superset of what the final recommendations use, so that the assembly can
 * run without querying. Empty when nothing can be recommended.
 */
export function competitiveContextLeagueIds(
  criteria: TransferAnalysisCriteria,
  draft: TransferAnalysisDraft,
  run: AgentRunEvidence,
): string[] {
  const club = collectClubEvidence(criteria, run);

  if (club.status !== 'available') {
    return [];
  }

  const proposed = new Set(draft.candidates.map((item) => item.playerId));
  const candidates = qualifyingSearches(criteria, run)
    .flatMap((search) => search.candidates)
    .filter((candidate) => proposed.has(candidate.playerId));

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
