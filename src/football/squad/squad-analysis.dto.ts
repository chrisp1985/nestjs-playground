import type {
  PlayerAdvancedStatistics,
  PlayerAppearanceSummary,
  PlayerCoreStatistics,
} from '../statistics/player-statistics.dto.js';
import type {
  ObservedPositionOrUnknown,
  PositionMappingDescription,
} from './position-mapping.js';

/** Which club and which slice of its season to analyse. */
export interface SquadAnalysisQuery {
  clubId: string;
  season: string;
  leagueId?: string | null;
}

export interface SquadAnalysisScope {
  season: string;
  /** Null: every league the club played in during the season. */
  leagueId: string | null;
}

export interface SquadAnalysisClub {
  clubId: string;
  name: string;
  imageUrl: string | null;
}

export interface FormationCount {
  /** Null when the provider reported no formation. */
  formation: string | null;
  matches: number;
}

/** The ingested matches the analysis is based on. */
export interface ClubMatchSummary {
  /** Ingested matches in scope in which the club played. */
  total: number;
  earliestKickoffAt: Date | null;
  latestKickoffAt: Date | null;
  leagueIds: string[];
  /** Formations the club started with, most frequent first. */
  formations: FormationCount[];
}

/** A count and the count it is a share of. */
export interface Share {
  count: number;
  of: number;
  /** count / of * 100, to one decimal place; null when `of` is zero. */
  percentage: number | null;
}

// --- Observed squad ----------------------------------------------------------

/**
 * - appeared: at least one appearance (minutes, or a start) in scope.
 * - named_without_appearance: only ever in a matchday squad without playing,
 *   e.g. an unused substitute.
 */
export type ObservedSquadStatus = 'appeared' | 'named_without_appearance';

/** How often the player was in the club's matchday squad (starters and bench). */
export interface MatchdaySquadSummary {
  matches: number;
  /** Matchday squads in which the player did not appear. */
  withoutAppearance: number;
  mostRecentKickoffAt: Date;
}

export interface PositionIdCount {
  /** The provider's formation position id; null when not reported. */
  positionId: number | null;
  starts: number;
}

export interface PlayerPositionFrequency {
  position: ObservedPositionOrUnknown;
  starts: number;
  /** Share of the player's line-up starts. */
  shareOfStarts: Share;
  positionIds: PositionIdCount[];
  formations: FormationCount[];
  mostRecentStartAt: Date;
}

export interface PlayerObservedPositions {
  /** Starts in the club's line-ups, whatever the position evidence. */
  lineupStarts: number;
  /** Share of the club's ingested matches in which the player started. */
  shareOfClubMatchesStarted: Share;
  /**
   * The most frequent known starting position; null without one. Ties go to
   * the most recent start, then pitch order, and are flagged in `primaryTied`.
   */
  primary: PlayerPositionFrequency | null;
  primaryTied: boolean;
  /** Other known starting positions, most frequent first. */
  secondary: PlayerPositionFrequency[];
  /** Starts whose position is unknown (missing or unrecognised id). */
  unknown: PlayerPositionFrequency | null;
}

export interface ObservedSquadPlayer {
  playerId: string;
  name: string;
  imageUrl: string | null;
  status: ObservedSquadStatus;
  matchdaySquads: MatchdaySquadSummary;
  /**
   * Appearances, starts and minutes from the shared player aggregation: only
   * matches with a player statistics record count.
   */
  appearances: PlayerAppearanceSummary;
  mostRecentAppearanceAt: Date | null;
  positions: PlayerObservedPositions;
  core: PlayerCoreStatistics;
  advanced: PlayerAdvancedStatistics;
}

// --- Positional analysis -----------------------------------------------------

export interface PositionPlayerStarts {
  playerId: string;
  name: string;
  starts: number;
  /** Share of all starts in this position. */
  shareOfPositionStarts: Share;
  /** Share of the club's ingested matches in which they started here. */
  shareOfClubMatches: Share;
  mostRecentStartAt: Date;
}

export interface PositionAnalysis {
  position: ObservedPositionOrUnknown;
  label: string;
  distinctPlayers: number;
  /** Starting slots observed in this position across all club matches. */
  totalStarts: number;
  /** Matches in which at least one player started in this position. */
  matchesWithStarter: number;
  positionIds: PositionIdCount[];
  /** Most starts first. */
  players: PositionPlayerStarts[];
}

/** Starting slots without usable position evidence. */
export interface UnknownPositionEvidence {
  missingPositionId: number;
  unrecognisedPositionIds: PositionIdCount[];
}

export interface PositionalAnalysis {
  /** Every mapped position, in pitch order, including ones never observed. */
  positions: PositionAnalysis[];
  /** Starts the mapping could not place; null when there are none. */
  unknown: PositionAnalysis | null;
  unknownEvidence: UnknownPositionEvidence;
}

// --- Coverage and limitations -----------------------------------------------

export interface SquadDataCoverage {
  clubMatches: number;
  matchesWithTeamStatistics: number;
  matchesWithFormation: number;
  matchesWithLineups: number;
  matchesWithPlayerStatistics: number;
  startingSlots: {
    total: number;
    mappedPosition: number;
    missingPositionId: number;
    unrecognisedPositionId: number;
  };
  matchdaySquadEntries: {
    total: number;
    /** Entries with player statistics but no line-up entry. */
    withoutLineupEntry: number;
    /**
     * Entries with a line-up entry but no player statistics; these never
     * count as appearances in the shared aggregation.
     */
    withoutPlayerStatistics: number;
  };
}

export type SquadLimitationCode =
  | 'observed_not_authoritative_squad'
  | 'historical_membership_not_current'
  | 'absence_not_interpreted'
  | 'formation_slot_not_natural_position'
  | 'minutes_not_attributed_to_positions'
  | 'provisional_position_mapping'
  | 'no_depth_judgement'
  | 'no_ingested_matches'
  | 'matches_without_lineups'
  | 'matches_without_player_statistics'
  | 'unknown_starting_positions'
  | 'lineup_entries_without_statistics';

export interface SquadLimitation {
  code: SquadLimitationCode;
  message: string;
}

export interface SquadAnalysis {
  club: SquadAnalysisClub;
  scope: SquadAnalysisScope;
  matches: ClubMatchSummary;
  /**
   * Everyone observed in the club's matchday squads in scope. This is not the
   * club's registered or current squad.
   */
  observedSquad: ObservedSquadPlayer[];
  positionalAnalysis: PositionalAnalysis;
  positionMapping: PositionMappingDescription;
  coverage: SquadDataCoverage;
  limitations: SquadLimitation[];
}
