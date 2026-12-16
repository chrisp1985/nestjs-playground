import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { FootballClub } from '../football-data.types.js';
import { PlayerAggregationRepository } from '../statistics/player-aggregation.repository.js';
import type { PlayerAggregate } from '../statistics/player-aggregation.query.js';
import {
  buildClubMatchesQuery,
  buildSquadMembersQuery,
  buildStartingSlotsQuery,
  decodeClubMatchRow,
  decodeSquadMemberRow,
  decodeStartingSlotRow,
  type ClubMatchRow,
  type SquadAnalysisSqlScope,
  type SquadMemberRow,
  type StartingSlotRow,
} from './squad-analysis.query.js';

export interface SquadEvidence {
  club: FootballClub;
  matches: ClubMatchRow[];
  members: SquadMemberRow[];
  startingSlots: StartingSlotRow[];
  /** Shared player aggregation, restricted to the club and scope. */
  aggregates: PlayerAggregate[];
}

/**
 * Reads the evidence for a squad analysis. A fixed number of set-based
 * queries, whatever the squad size, all in one REPEATABLE READ transaction so
 * every part comes from the same snapshot even during a re-import.
 */
@Injectable()
export class SquadAnalysisRepository {
  constructor(
    private readonly dataSource: DataSource,
    private readonly playerAggregation: PlayerAggregationRepository,
  ) {}

  /** Null when the club id is unknown. */
  async loadEvidence(
    scope: SquadAnalysisSqlScope,
  ): Promise<SquadEvidence | null> {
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

      const run = async <T>(
        query: { sql: string; parameters: unknown[] },
        decode: (row: Record<string, unknown>) => T,
      ): Promise<T[]> => {
        const rows: Record<string, unknown>[] = await manager.query(
          query.sql,
          query.parameters,
        );

        return rows.map(decode);
      };

      const matches = await run(
        buildClubMatchesQuery(scope),
        decodeClubMatchRow,
      );
      const members = await run(
        buildSquadMembersQuery(scope),
        decodeSquadMemberRow,
      );
      const startingSlots = await run(
        buildStartingSlotsQuery(scope),
        decodeStartingSlotRow,
      );
      const { aggregates } = await this.playerAggregation.aggregate(
        {
          season: scope.season,
          leagueId: scope.leagueId,
          clubId: scope.clubId,
          playerIds: null,
        },
        manager,
      );

      return { club, matches, members, startingSlots, aggregates };
    });
  }
}
