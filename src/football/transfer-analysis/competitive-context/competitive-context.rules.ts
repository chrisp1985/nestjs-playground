import type {
  ClubCompetitiveEvidence,
  ClubStandingEvidence,
  CompetitiveComparison,
  RecommendationCompetitiveContext,
  RelativePerformance,
} from './competitive-context.dto.js';

/*
 * The rules behind a competitive context. Pure, and shared by the assessment
 * that applies them and the runtime validation that checks them.
 */

/**
 * Fewest matches a club must have played for its standing to be compared. A
 * heuristic: over fewer, one result moves points per game by 0.75 or more.
 */
export const MIN_MATCHES_FOR_COMPARISON = 5;

export function evidenceAvailability(
  target: Pick<ClubCompetitiveEvidence, 'status'>,
  candidate: Pick<ClubCompetitiveEvidence, 'status'>,
): RecommendationCompetitiveContext['evidenceAvailability'] {
  const statuses = [target.status, candidate.status];

  if (statuses.every((status) => status === 'available')) {
    return 'complete';
  }

  return statuses.every((status) => status === 'unavailable')
    ? 'none'
    : 'partial';
}

/** The differences between two clubs of one league, target minus candidate. */
export function compareStandings(
  target: ClubStandingEvidence,
  candidate: ClubStandingEvidence,
): Pick<
  Extract<CompetitiveComparison, { kind: 'same_league' }>,
  'performance' | 'positionDifference' | 'pointsPerGameDifference'
> {
  const positionDifference = target.position - candidate.position;
  const pointsPerGameDifference =
    Math.round((target.pointsPerGame - candidate.pointsPerGame) * 100) / 100;

  return {
    performance: relativePerformance(
      positionDifference,
      pointsPerGameDifference,
    ),
    positionDifference,
    pointsPerGameDifference,
  };
}

/**
 * Points per game decides, because clubs may have played different numbers of
 * matches. League position must not contradict it.
 */
function relativePerformance(
  positionDifference: number,
  pointsPerGameDifference: number,
): RelativePerformance {
  if (pointsPerGameDifference === 0) {
    return 'level';
  }

  const lower = pointsPerGameDifference < 0;

  if (lower ? positionDifference < 0 : positionDifference > 0) {
    return 'mixed';
  }

  return lower ? 'target_lower' : 'target_higher';
}
