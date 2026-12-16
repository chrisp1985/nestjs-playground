import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { FootballPlayer } from '../football-data.types.js';
import {
  buildPlayerAggregateQuery,
  buildPlayerClubQuery,
  decodePlayerAggregateRow,
  decodePlayerClubRow,
  type PlayerAggregate,
  type PlayerAggregationScope,
  type PlayerClubAggregate,
} from './player-aggregation.query.js';

export interface PlayerAggregationResult {
  /** Only players with at least one appearance in scope. */
  aggregates: PlayerAggregate[];
  clubs: PlayerClubAggregate[];
}

/**
 * Reads aggregated player statistics from the ingested football data. Shared
 * by every service that needs per-player aggregates over a scope.
 */
@Injectable()
export class PlayerAggregationRepository {
  constructor(private readonly dataSource: DataSource) {}

  async findPlayer(playerId: string): Promise<FootballPlayer | null> {
    const rows: FootballPlayer[] = await this.dataSource.query(
      `SELECT
                player_id AS "playerId",
                name,
                image_url AS "imageUrl"
            FROM football_players
            WHERE player_id = $1`,
      [playerId],
    );

    return rows[0] ?? null;
  }

  /**
   * Both queries run in one REPEATABLE READ transaction, so the totals and
   * the club breakdown come from the same snapshot even while a match is
   * being re-imported. Pass `manager` to run them inside a transaction the
   * caller already holds instead, sharing its snapshot.
   */
  async aggregate(
    scope: PlayerAggregationScope,
    manager?: EntityManager,
  ): Promise<PlayerAggregationResult> {
    if (manager) {
      return runAggregation(manager, scope);
    }

    return this.dataSource.transaction('REPEATABLE READ', (transaction) =>
      runAggregation(transaction, scope),
    );
  }
}

async function runAggregation(
  manager: EntityManager,
  scope: PlayerAggregationScope,
): Promise<PlayerAggregationResult> {
  const aggregateQuery = buildPlayerAggregateQuery(scope);
  const clubQuery = buildPlayerClubQuery(scope);

  const aggregateRows: Record<string, unknown>[] = await manager.query(
    aggregateQuery.sql,
    aggregateQuery.parameters,
  );
  const clubRows: Record<string, unknown>[] = await manager.query(
    clubQuery.sql,
    clubQuery.parameters,
  );

  return {
    aggregates: aggregateRows.map(decodePlayerAggregateRow),
    clubs: clubRows.map(decodePlayerClubRow),
  };
}
