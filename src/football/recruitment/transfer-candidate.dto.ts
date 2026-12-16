import type {
  ObservedPosition,
  PositionMappingDescription,
} from '../squad/position-mapping.js';
import type { PlayerPositionFrequency } from '../squad/squad-analysis.dto.js';
import type {
  MinutesTotal,
  PlayerAdvancedStatistics,
  PlayerAppearanceSummary,
  PlayerCoreStatistics,
} from '../statistics/player-statistics.dto.js';
import type { CandidateMetricKind } from './candidate-metrics.js';

// --- Request -----------------------------------------------------------------

export const METRIC_FILTER_OPERATORS = [
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
] as const;

export type MetricFilterOperator = (typeof METRIC_FILTER_OPERATORS)[number];

export const SORT_DIRECTIONS = ['desc', 'asc'] as const;

export type SortDirection = (typeof SORT_DIRECTIONS)[number];

/** A numeric comparison on one catalogued metric (see CANDIDATE_METRICS). */
export interface MetricFilter {
  /** A candidate metric id, e.g. `progressivePasses.per90`. */
  metric: string;
  operator: MetricFilterOperator;
  value: number;
}

/**
 * A minimum amount of evidence behind one metric. For a per-90 metric the
 * thresholds apply to its per-90-eligible appearances and minutes; for any
 * other metric, to the appearances that reported it.
 */
export interface MetricCoverageRequirement {
  metric: string;
  /** Minimum appearances the value is based on. */
  minMatches?: number;
  /** Minimum minutes the value is measured over; per-90 metrics only. */
  minMinutes?: number;
}

export interface CandidateSort {
  metric: string;
  direction?: SortDirection;
}

/**
 * The search request as a caller (later, an LLM tool) supplies it. Validated
 * at runtime by validateTransferCandidateSearch; unknown fields are rejected.
 */
export interface TransferCandidateSearchRequest {
  season: string;
  /** Recruitment leagues; omitted or null for every ingested league. */
  leagueIds?: string[] | null;
  /** Matched by any observed starting position, primary or secondary. */
  positions?: ObservedPosition[] | null;
  /** Players whose most recent observed club is this club are excluded. */
  excludeClubId?: string | null;
  /** Minimum standard-feed minutes in scope; missing minutes count as 0. */
  minMinutes: number;
  metricFilters?: MetricFilter[];
  coverageRequirements?: MetricCoverageRequirement[];
  /** Defaults to minutesPlayed, descending. */
  sort?: CandidateSort;
  /** Defaults to 20; at most 50. */
  limit?: number;
}

// --- Applied criteria --------------------------------------------------------

export interface AppliedMetricFilter extends MetricFilter {
  kind: CandidateMetricKind;
}

export interface AppliedCoverageRequirement {
  metric: string;
  kind: CandidateMetricKind;
  minMatches: number | null;
  minMinutes: number | null;
  /** What the thresholds are applied to. */
  appliesTo: 'reporting_appearances' | 'per90_eligible_appearances';
}

export interface TransferCandidateCriteria {
  season: string;
  /** Null: every ingested league in the season. */
  leagueIds: string[] | null;
  positions: ObservedPosition[] | null;
  excludeClubId: string | null;
  minMinutes: number;
  metricFilters: AppliedMetricFilter[];
  coverageRequirements: AppliedCoverageRequirement[];
  sort: {
    metric: string;
    kind: CandidateMetricKind;
    direction: SortDirection;
    /** Candidates without a value for the sort metric always sort last. */
    nulls: 'last';
    /** Applied in order after the sort metric. */
    tieBreakers: readonly string[];
  };
  limit: number;
}

// --- Candidates --------------------------------------------------------------

export interface ObservedClub {
  clubId: string;
  name: string;
  imageUrl: string | null;
}

export interface ObservedAppearance {
  matchId: string;
  kickoffAt: Date;
  clubId: string;
  clubName: string;
  leagueId: string;
  leagueName: string;
  /** Whether the match is in one of the searched recruitment leagues. */
  withinRecruitmentLeagues: boolean;
}

/**
 * The club the player represented in their latest appearance in the locally
 * ingested data for the season, in any league. Observed evidence only: it
 * does NOT establish the player's current registration.
 *
 * - observed: one club at the latest appearance.
 * - ambiguous: more than one club at the same latest kick-off time; no club
 *   is chosen, all are listed in `clubs`.
 */
export interface MostRecentObservedClub {
  status: 'observed' | 'ambiguous';
  /** Null when ambiguous. */
  club: ObservedClub | null;
  /** Every club at the latest kick-off (one unless ambiguous). */
  clubs: ObservedClub[];
  lastAppearanceAt: Date;
  /** The appearance(s) at the latest kick-off. */
  evidence: ObservedAppearance[];
  basis: string;
}

export interface CandidateClubRepresentation extends ObservedClub {
  appearances: number;
  starts: number;
  minutesPlayed: MinutesTotal;
}

export interface CandidateLeagueRepresentation {
  leagueId: string;
  name: string;
  appearances: number;
  starts: number;
  minutesPlayed: MinutesTotal;
}

export interface RequestedPositionMatch {
  position: ObservedPosition;
  starts: number;
  /** Share of the player's starting slots in scope. */
  shareOfStarts: PlayerPositionFrequency['shareOfStarts'];
  isPrimary: boolean;
}

export interface CandidatePositions {
  /** Starting slots in scope, whatever the position evidence. */
  lineupStarts: number;
  primary: PlayerPositionFrequency | null;
  primaryTied: boolean;
  secondary: PlayerPositionFrequency[];
  /** Starts whose position is unknown (missing or unrecognised id). */
  unknown: PlayerPositionFrequency | null;
  /** Requested positions this player has starts in; empty without a filter. */
  matchedRequestedPositions: RequestedPositionMatch[];
}

export interface TransferCandidate {
  /** 1-based position in the sorted result. */
  rank: number;
  playerId: string;
  name: string;
  imageUrl: string | null;
  sortValue: { metric: string; value: number | null };
  mostRecentObservedClub: MostRecentObservedClub;
  /** Latest appearance within the search scope (season and leagues). */
  mostRecentAppearanceInScope: ObservedAppearance;
  /** Clubs the player appeared for within the scope, earliest first. */
  clubsInScope: CandidateClubRepresentation[];
  /** Leagues the player appeared in within the scope. */
  leaguesInScope: CandidateLeagueRepresentation[];
  positions: CandidatePositions;
  appearances: PlayerAppearanceSummary;
  core: PlayerCoreStatistics;
  advanced: PlayerAdvancedStatistics;
}

// --- Search result -----------------------------------------------------------

export interface CandidateExclusionSummary {
  clubId: string;
  /** Null when the club is not in the ingested data. */
  clubName: string | null;
  /** Otherwise-eligible players excluded by most recent observed club. */
  excludedCandidates: number;
  /** Of those, players whose latest club evidence was ambiguous. */
  excludedWithAmbiguousClubEvidence: number;
}

export interface LeagueCoverage {
  leagueId: string;
  name: string;
  matches: number;
  matchesWithPlayerStatistics: number;
  matchesWithAdvancedStatistics: number;
  matchesWithLineups: number;
}

export interface SearchDataCoverage {
  /** Ingested matches in the season and recruitment leagues. */
  matchesInScope: number;
  earliestKickoffAt: Date | null;
  latestKickoffAt: Date | null;
  leagues: LeagueCoverage[];
  /** Requested league ids with no ingested match in the season. */
  requestedLeaguesWithoutMatches: string[];
  /** Players with at least one appearance in scope, before any filter. */
  playersWithAppearancesInScope: number;
}

export interface SearchLimitation {
  code: string;
  message: string;
}

export interface TransferCandidateSearchResult {
  criteria: TransferCandidateCriteria;
  /** Players meeting every criterion, before the limit is applied. */
  totalEligibleCandidates: number;
  returnedCandidates: number;
  exclusion: CandidateExclusionSummary | null;
  candidates: TransferCandidate[];
  dataCoverage: SearchDataCoverage;
  /**
   * What the data is: observed match performance from locally ingested
   * matches, not authoritative squad, registration or contract data.
   */
  dataNature: {
    source: 'locally_ingested_matches';
    observedPerformanceOnly: true;
    statement: string;
  };
  positionMapping: PositionMappingDescription;
  limitations: SearchLimitation[];
}
