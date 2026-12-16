import type {
  AdditiveStatistic,
  AverageStatistic,
  MinutesTotal,
  WeightedAverageStatistic,
} from './player-metrics.js';

export type {
  AdditiveStatistic,
  AverageStatistic,
  MetricCoverage,
  MinutesBasis,
  MinutesTotal,
  WeightedAverageStatistic,
} from './player-metrics.js';

/** Which player and which slice of their season to aggregate. */
export interface PlayerStatisticsQuery {
  playerId: string;
  season: string;
  leagueId?: string | null;
  /** Only matches in which the player represented this club. */
  clubId?: string | null;
}

export interface PlayerStatisticsScope {
  season: string;
  leagueId: string | null;
  clubId: string | null;
}

export interface PlayerClubRepresentation {
  clubId: string;
  name: string;
  imageUrl: string | null;
  appearances: number;
  starts: number;
  minutesPlayed: MinutesTotal;
}

export interface PlayerAppearanceSummary {
  /** Matches in which the player actually took part. */
  matches: number;
  starts: number;
  /** Appearances with line-up data, i.e. for which `starts` is known. */
  matchesWithLineupData: number;
  minutesPlayed: MinutesTotal;
  /** Minutes reported by the advanced feed (includes stoppage time). */
  advancedMinutesPlayed: MinutesTotal;
}

export interface PlayerCoreStatistics {
  goals: AdditiveStatistic;
  assists: AdditiveStatistic;
  expectedGoals: AdditiveStatistic;
  expectedAssists: AdditiveStatistic;
  averageRating: AverageStatistic;
}

export interface PlayerAdvancedStatistics {
  /** Pass attempts. */
  passes: AdditiveStatistic;
  /** Percentage (0-100), weighted by attempts; weightTotal is attempts. */
  passAccuracy: WeightedAverageStatistic;
  progressivePasses: AdditiveStatistic;
  keyPasses: AdditiveStatistic;
  throughBalls: AdditiveStatistic;
  crosses: AdditiveStatistic;
  progressiveCarries: AdditiveStatistic;
  takeOns: AdditiveStatistic;
  successfulTakeOns: AdditiveStatistic;
  chancesCreated: AdditiveStatistic;
  tackles: AdditiveStatistic;
  interceptions: AdditiveStatistic;
  clearances: AdditiveStatistic;
  blocks: AdditiveStatistic;
  duelsWon: AdditiveStatistic;
  aerials: AdditiveStatistic;
  aerialsWon: AdditiveStatistic;
}

export interface PlayerStatistics {
  playerId: string;
  name: string;
  imageUrl: string | null;
  scope: PlayerStatisticsScope;
  /** Clubs the player appeared for within the scope, earliest first. */
  clubs: PlayerClubRepresentation[];
  appearances: PlayerAppearanceSummary;
  core: PlayerCoreStatistics;
  advanced: PlayerAdvancedStatistics;
}
