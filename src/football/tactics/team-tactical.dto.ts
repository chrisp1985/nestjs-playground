import type {
  TeamMetricMethod,
  TeamTacticalMetrics,
} from './team-tactical-metrics.js';

export type {
  MeanOfMatchValuesStatistic,
  PooledRatioStatistic,
  SumStatistic,
  TeamMetricCoverage,
  TeamTacticalMetrics,
  WeightedMeanStatistic,
} from './team-tactical-metrics.js';

/** Which club and which slice of its season to profile. */
export interface TeamTacticalQuery {
  clubId: string;
  season: string;
  leagueId?: string | null;
}

export interface TeamTacticalScope {
  season: string;
  /** Null: every league the club played in during the season. */
  leagueId: string | null;
}

export interface TeamTacticalClub {
  clubId: string;
  name: string;
  imageUrl: string | null;
}

/** The ingested matches the profile is based on. */
export interface TeamMatchSummary {
  /** Ingested matches in scope in which the club played. */
  ingested: number;
  earliestKickoffAt: Date | null;
  latestKickoffAt: Date | null;
  leagueIds: string[];
}

/**
 * Results over matches with a result: finished, with both scores reported.
 * Per-match figures divide by `matchesWithResult`, never by `matches`.
 */
export interface TeamResultSummary {
  /** Ingested matches at this venue. */
  matches: number;
  matchesWithResult: number;
  wins: number;
  draws: number;
  losses: number;
  goalsScored: number;
  goalsConceded: number;
  goalDifference: number;
  /** Null without a match with a result. */
  goalsScoredPerMatch: number | null;
  goalsConcededPerMatch: number | null;
}

export interface TeamResults {
  overall: TeamResultSummary;
  home: TeamResultSummary;
  away: TeamResultSummary;
}

export interface FormationFrequency {
  formation: string;
  matches: number;
  /** matches / matchesWithFormation, unrounded. */
  proportion: number;
}

export interface TeamFormations {
  matchesWithFormation: number;
  /** Matches with no formation reported for the club. */
  matchesWithoutFormation: number;
  /** Most frequent first. */
  frequencies: FormationFrequency[];
}

export interface TeamTacticalCoverage {
  ingestedMatches: number;
  matchesWithResult: number;
  matchesWithTeamStatistics: number;
  matchesWithFormation: number;
  matchesWithAdvancedStatistics: number;
  /**
   * Metrics reported in fewer matches than have advanced statistics, with
   * how many matches report them.
   */
  partialMetrics: PartialMetricCoverage[];
}

export interface PartialMetricCoverage {
  /** `category.metric`, e.g. `creation.xag`. */
  metric: string;
  matchesWithData: number;
  matchesWithAdvancedStatistics: number;
}

export type TeamTacticalLimitationCode =
  | 'ingested_matches_not_full_season'
  | 'no_tactical_labels'
  | 'provider_metric_definitions'
  | 'match_level_averages_not_season_ratios'
  | 'no_ingested_matches'
  | 'matches_without_advanced_statistics'
  | 'matches_without_result'
  | 'matches_without_formation'
  | 'partial_metric_coverage';

export interface TeamTacticalLimitation {
  code: TeamTacticalLimitationCode;
  message: string;
}

export interface TeamTacticalProfile {
  club: TeamTacticalClub;
  scope: TeamTacticalScope;
  matches: TeamMatchSummary;
  results: TeamResults;
  formations: TeamFormations;
  /** Aggregated advanced team metrics; each carries its method and coverage. */
  metrics: TeamTacticalMetrics;
  aggregationMethods: Readonly<Record<TeamMetricMethod, string>>;
  coverage: TeamTacticalCoverage;
  limitations: TeamTacticalLimitation[];
}
