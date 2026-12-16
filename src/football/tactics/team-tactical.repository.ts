import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { FootballClub } from '../football-data.types.js';
import type { TeamTacticalMetrics } from './team-tactical-metrics.js';
import {
  buildTeamMatchesQuery,
  buildTeamMetricsQuery,
  decodeTeamMatchRow,
  decodeTeamMetricsRow,
  type TeamMatchRow,
  type TeamTacticalSqlScope,
} from './team-tactical.query.js';

export interface TeamTacticalEvidence {
  club: FootballClub;
  matches: TeamMatchRow[];
  metrics: TeamTacticalMetrics;
}

/**
 * Reads the evidence for a club's tactical profile: the club, its matches in
 * scope and the aggregated metrics. Three set-based queries in one REPEATABLE
 * READ transaction, so the match list and the metric coverage come from the
 * same snapshot even during a re-import.
 */
@Injectable()
export class TeamTacticalRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Null when the club id is unknown. */
  async loadEvidence(
    scope: TeamTacticalSqlScope,
  ): Promise<TeamTacticalEvidence | null> {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const clubs: FootballClub[] = await manager.query(
        `SELECT
                club_id AS "clubId",
                name,
                image_url AS "imageUrl"
            FROM football_clubs
            WHERE club_id = $1`,
        [scope.clubId],
      );
      const club = clubs[0];

      if (!club) {
        return null;
      }

      const matchesQuery = buildTeamMatchesQuery(scope);
      const matchRows: Record<string, unknown>[] = await manager.query(
        matchesQuery.sql,
        matchesQuery.parameters,
      );
      const matches = matchRows.map(decodeTeamMatchRow);

      const metricsQuery = buildTeamMetricsQuery(scope);
      const [metricsRow]: Record<string, unknown>[] = await manager.query(
        metricsQuery.sql,
        metricsQuery.parameters,
      );
      const metrics = decodeTeamMetricsRow(metricsRow, {
        clubMatches: matches.length,
        matchesWithAdvancedStatistics: matches.filter(
          (match) => match.hasAdvancedStatistics,
        ).length,
      });

      return { club, matches, metrics };
    });
  }
}
