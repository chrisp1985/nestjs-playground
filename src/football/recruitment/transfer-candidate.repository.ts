import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { FootballClub } from '../football-data.types.js';
import {
  decodeStartingSlotRow,
  type StartingSlotRow,
} from '../squad/squad-analysis.query.js';
import {
  buildPlayerClubQuery,
  decodePlayerClubRow,
  type PlayerClubAggregate,
  type SqlQuery,
} from '../statistics/player-aggregation.query.js';
import {
  buildCandidateLeaguesQuery,
  buildCandidateSearchQuery,
  buildCandidateStartingSlotsQuery,
  buildClubLookupQuery,
  buildRecentAppearancesQuery,
  buildScopeCoverageQuery,
  decodeCandidateLeagueRow,
  decodeCandidateSearchRows,
  decodeClubRow,
  decodeLeagueCoverageRow,
  decodeRecentAppearanceRow,
  searchScope,
  type CandidateLeagueRow,
  type CandidateSearchRows,
  type LeagueCoverageRow,
  type RecentAppearanceRow,
} from './transfer-candidate.query.js';
import type { ValidatedTransferCandidateSearch } from './transfer-candidate.validation.js';

export interface CandidateSearchEvidence {
  search: CandidateSearchRows;
  leagueCoverage: LeagueCoverageRow[];
  /** Null without an exclusion, or when the club is not ingested. */
  excludedClub: FootballClub | null;
  /** The rows below cover only the returned candidates. */
  clubs: PlayerClubAggregate[];
  leagues: CandidateLeagueRow[];
  startingSlots: StartingSlotRow[];
  recentAppearances: RecentAppearanceRow[];
}

/**
 * Reads the evidence for a transfer candidate search. At most seven
 * set-based queries whatever the number of players: the search itself
 * (aggregation, filtering, sorting and limiting in PostgreSQL), scope
 * coverage, the excluded club, and four detail queries restricted to the
 * returned page (at most 50 players). All run in one REPEATABLE READ
 * transaction, so every part comes from the same snapshot even while a
 * match is being re-imported.
 */
@Injectable()
export class TransferCandidateRepository {
  constructor(private readonly dataSource: DataSource) {}

  async search(
    search: ValidatedTransferCandidateSearch,
  ): Promise<CandidateSearchEvidence> {
    return this.dataSource.transaction('REPEATABLE READ', (manager) =>
      loadEvidence(manager, search),
    );
  }
}

async function loadEvidence(
  manager: EntityManager,
  search: ValidatedTransferCandidateSearch,
): Promise<CandidateSearchEvidence> {
  const run = async <T>(
    query: SqlQuery,
    decode: (row: Record<string, unknown>) => T,
  ): Promise<T[]> => {
    const rows: Record<string, unknown>[] = await manager.query(
      query.sql,
      query.parameters,
    );

    return rows.map(decode);
  };

  const searchQuery = buildCandidateSearchQuery(search);
  const result = decodeCandidateSearchRows(
    await manager.query(searchQuery.sql, searchQuery.parameters),
  );
  const leagueCoverage = await run(
    buildScopeCoverageQuery(search),
    decodeLeagueCoverageRow,
  );
  const excludedClub =
    search.criteria.excludeClubId === null
      ? null
      : ((
          await run(
            buildClubLookupQuery(search.criteria.excludeClubId),
            decodeClubRow,
          )
        )[0] ?? null);

  const playerIds = result.candidates.map((candidate) => candidate.playerId);

  if (playerIds.length === 0) {
    return {
      search: result,
      leagueCoverage,
      excludedClub,
      clubs: [],
      leagues: [],
      startingSlots: [],
      recentAppearances: [],
    };
  }

  return {
    search: result,
    leagueCoverage,
    excludedClub,
    clubs: await run(
      buildPlayerClubQuery(searchScope(search, playerIds)),
      decodePlayerClubRow,
    ),
    leagues: await run(
      buildCandidateLeaguesQuery(search, playerIds),
      decodeCandidateLeagueRow,
    ),
    startingSlots: await run(
      buildCandidateStartingSlotsQuery(search, playerIds),
      decodeStartingSlotRow,
    ),
    recentAppearances: await run(
      buildRecentAppearancesQuery(search, playerIds),
      decodeRecentAppearanceRow,
    ),
  };
}
