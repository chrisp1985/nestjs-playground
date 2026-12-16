import { Injectable } from '@nestjs/common';
import {
  emptyPlayerAggregate,
  type PlayerAggregate,
} from './player-aggregation.query.js';
import { PlayerAggregationRepository } from './player-aggregation.repository.js';
import type {
  PlayerStatistics,
  PlayerStatisticsQuery,
  PlayerStatisticsScope,
} from './player-statistics.dto.js';

/** Raised before any database work for a malformed query. */
export class InvalidPlayerStatisticsQueryError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid player statistics query: ${reason}`);
    this.name = 'InvalidPlayerStatisticsQueryError';
  }
}

/**
 * Aggregated statistics for one player over a season, optionally narrowed to
 * a league and to the club they represented. Reads only locally ingested data.
 */
@Injectable()
export class PlayerStatisticsService {
  constructor(private readonly repository: PlayerAggregationRepository) {}

  /** Null when the player id is unknown. */
  async getPlayerStatistics(
    query: PlayerStatisticsQuery,
  ): Promise<PlayerStatistics | null> {
    const { playerId, scope } = normaliseQuery(query);
    const player = await this.repository.findPlayer(playerId);

    if (!player) {
      return null;
    }

    const { aggregates, clubs } = await this.repository.aggregate({
      ...scope,
      playerIds: [playerId],
    });

    const aggregate =
      aggregates.find((row) => row.playerId === playerId) ??
      emptyPlayerAggregate(playerId);

    return {
      playerId: player.playerId,
      name: player.name,
      imageUrl: player.imageUrl,
      scope,
      clubs: clubs
        .filter((club) => club.playerId === playerId)
        .map(({ playerId: _playerId, ...club }) => club),
      ...toPlayerStatisticsSections(aggregate),
    };
  }
}

/** Groups an aggregate into the appearance, core and advanced sections. */
export function toPlayerStatisticsSections(
  aggregate: PlayerAggregate,
): Pick<PlayerStatistics, 'appearances' | 'core' | 'advanced'> {
  const { additive, averages, weightedAverages } = aggregate;

  return {
    appearances: {
      matches: aggregate.appearances,
      starts: aggregate.starts,
      matchesWithLineupData: aggregate.matchesWithLineupData,
      minutesPlayed: aggregate.minutesPlayed,
      advancedMinutesPlayed: aggregate.advancedMinutesPlayed,
    },
    core: {
      goals: additive.goals,
      assists: additive.assists,
      expectedGoals: additive.expectedGoals,
      expectedAssists: additive.expectedAssists,
      averageRating: averages.averageRating,
    },
    advanced: {
      passes: additive.passes,
      passAccuracy: weightedAverages.passAccuracy,
      progressivePasses: additive.progressivePasses,
      keyPasses: additive.keyPasses,
      throughBalls: additive.throughBalls,
      crosses: additive.crosses,
      progressiveCarries: additive.progressiveCarries,
      takeOns: additive.takeOns,
      successfulTakeOns: additive.successfulTakeOns,
      chancesCreated: additive.chancesCreated,
      tackles: additive.tackles,
      interceptions: additive.interceptions,
      clearances: additive.clearances,
      blocks: additive.blocks,
      duelsWon: additive.duelsWon,
      aerials: additive.aerials,
      aerialsWon: additive.aerialsWon,
    },
  };
}

function normaliseQuery(query: PlayerStatisticsQuery): {
  playerId: string;
  scope: PlayerStatisticsScope;
} {
  return {
    playerId: requireText(query.playerId, 'playerId'),
    scope: {
      season: requireText(query.season, 'season'),
      leagueId: optionalText(query.leagueId, 'leagueId'),
      clubId: optionalText(query.clubId, 'clubId'),
    },
  };
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidPlayerStatisticsQueryError(
      `${field} must be a non-empty string`,
    );
  }

  return value;
}

function optionalText(value: unknown, field: string): string | null {
  return value === undefined || value === null
    ? null
    : requireText(value, field);
}
