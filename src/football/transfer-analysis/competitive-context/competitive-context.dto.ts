import type { ObservedClubReference } from '../transfer-analysis.dto.js';

/*
 * The competitive context of one recommendation: where the recruiting club
 * and the player's most recent observed club stand in their leagues.
 *
 * Every figure is calculated from stored league results; none comes from an
 * official table or from the LLM. The context never changes a suitability
 * score or the ranking, and says nothing about budgets, wages, valuations,
 * reputation or whether a transfer could happen.
 */

/**
 * - available: the club's standing rests on enough results to compare.
 * - insufficient_coverage: a standing exists and is reported, but on too few
 *   matches to draw a comparison from.
 * - unavailable: there is no standing; `reason` says why.
 */
export const COMPETITIVE_EVIDENCE_STATUSES = [
  'available',
  'insufficient_coverage',
  'unavailable',
] as const;

export type CompetitiveEvidenceStatus =
  (typeof COMPETITIVE_EVIDENCE_STATUSES)[number];

/**
 * - ambiguous_club: several clubs at the latest observed kick-off.
 * - ambiguous_league: the club is known, but not one league to read it in.
 * - no_stored_results: no results are stored for the league and season. An
 *   unknown league id cannot be told apart from one not yet ingested.
 * - club_not_in_results: the league's results do not include the club.
 * - lookup_failed: the stored results could not be read. A technical failure,
 *   not a finding about the club.
 */
export const COMPETITIVE_EVIDENCE_GAPS = [
  'ambiguous_club',
  'ambiguous_league',
  'no_stored_results',
  'club_not_in_results',
  'lookup_failed',
] as const;

export type CompetitiveEvidenceGap = (typeof COMPETITIVE_EVIDENCE_GAPS)[number];

/** A club's calculated record; as ClubCompetitiveStanding. */
export interface ClubStandingEvidence {
  /** 1-based, by points, goal difference and goals for. */
  position: number;
  sharesPosition: boolean;
  clubsInStandings: number;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  points: number;
  /** Rounded to two decimal places. */
  pointsPerGame: number;
  goalDifference: number;
  pointsBehindLeader: number;
  /** Matches played fewer than the club with the most. */
  matchesBehindMostPlayed: number;
}

/** What the league's calculated standings rest on. */
export interface LeagueResultsEvidence {
  resultsCounted: number;
  /** Finished matches left out for a missing score or kick-off time. */
  finishedMatchesExcluded: number;
  /** UTC dates, YYYY-MM-DD; null without results. */
  earliestResultDate: string | null;
  latestResultDate: string | null;
  /** UTC date the results were fetched from the provider. */
  fetchedDate: string;
}

export interface ClubCompetitiveEvidence {
  status: CompetitiveEvidenceStatus;
  /** Set exactly when unavailable. */
  reason: CompetitiveEvidenceGap | null;
  /** Null exactly when the club is ambiguous; none is chosen. */
  club: ObservedClubReference | null;
  /** Null exactly when the club or league is ambiguous. */
  league: {
    leagueId: string;
    /** Null when no stored data names the league. */
    name: string | null;
  } | null;
  /** Null exactly when unavailable. */
  standing: ClubStandingEvidence | null;
  /** Null unless results are stored for the league. */
  coverage: LeagueResultsEvidence | null;
}

/**
 * The recruiting club relative to the player's club, by points per game.
 *
 * - level: equal points per game.
 * - mixed: points per game and league position point in opposite directions,
 *   which happens when the clubs have played different numbers of matches.
 */
export const RELATIVE_PERFORMANCES = [
  'target_higher',
  'target_lower',
  'level',
  'mixed',
] as const;

export type RelativePerformance = (typeof RELATIVE_PERFORMANCES)[number];

export type CompetitiveComparison =
  | {
      kind: 'same_league';
      performance: RelativePerformance;
      /** Target minus candidate club: positive when the target is lower. */
      positionDifference: number;
      /** Target minus candidate club: negative when the target is lower. */
      pointsPerGameDifference: number;
      summary: string;
    }
  | {
      /**
       * cross_league: each club is reported in its own league, and nothing is
       * compared. not_compared: the evidence for a comparison is missing.
       */
      kind: 'cross_league' | 'not_compared';
      summary: string;
    };

export const COMPETITIVE_COMPARISON_KINDS = [
  'same_league',
  'cross_league',
  'not_compared',
] as const satisfies readonly CompetitiveComparison['kind'][];

/**
 * - possible: the move would be to a lower-performing club of the same
 *   league. Not evidence that the player is unwilling or unavailable.
 * - not_indicated: the standings show no such step down. Not evidence that
 *   the player is willing or available.
 * - not_assessed: the clubs could not be compared.
 */
export const SPORTING_BARRIER_STATUSES = [
  'possible',
  'not_indicated',
  'not_assessed',
] as const;

export type SportingBarrierStatus = (typeof SPORTING_BARRIER_STATUSES)[number];

export interface SportingBarrier {
  status: SportingBarrierStatus;
  statement: string;
}

/**
 * - complete: both clubs' evidence is available.
 * - none: both are unavailable.
 * - partial: anything in between.
 */
export const COMPETITIVE_EVIDENCE_AVAILABILITIES = [
  'complete',
  'partial',
  'none',
] as const;

export type CompetitiveEvidenceAvailability =
  (typeof COMPETITIVE_EVIDENCE_AVAILABILITIES)[number];

export interface RecommendationCompetitiveContext {
  basis: 'calculated_from_results';
  /** The season both clubs' standings are read in. */
  season: string;
  evidenceAvailability: CompetitiveEvidenceAvailability;
  targetClub: ClubCompetitiveEvidence;
  /**
   * The player's most recent observed club, in the league of that appearance.
   * This can differ from the recommendation's `league`, which is limited to
   * the recruitment leagues.
   */
  candidateClub: ClubCompetitiveEvidence;
  comparison: CompetitiveComparison;
  sportingBarrier: SportingBarrier;
  /** At least one. */
  limitations: string[];
}
