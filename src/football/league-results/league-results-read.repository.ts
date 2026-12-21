import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type {
    LeagueResult,
    StoredLeagueResults,
} from './league-results.types.js';

interface SnapshotRow {
    league_id: string;
    season: string;
    league_name: string;
    league_country: string | null;
    fetched_at: Date;
    first_stored_at: Date;
    stored_at: Date;
    results_changed_at: Date;
    provider_match_count: number;
    duplicate_match_count: number;
    excluded_not_finished_count: number;
    excluded_missing_score_count: number;
    excluded_invalid_kickoff_count: number;
    excluded_statuses: Record<string, number>;
}

/**
 * Reads stored league results. Read-only. The snapshot row and its results
 * are read in one REPEATABLE READ transaction, so they always come from the
 * same ingestion run.
 */
@Injectable()
export class LeagueResultsReadRepository {
    constructor(private readonly dataSource: DataSource) {}

    /** Null when the league season has never been stored. */
    async findLeagueResults(
        leagueId: string,
        season: string,
    ): Promise<StoredLeagueResults | null> {
        return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
            const snapshots: SnapshotRow[] = await manager.query(
                `SELECT
                    league_id, season, league_name, league_country,
                    fetched_at, first_stored_at, stored_at, results_changed_at,
                    provider_match_count, duplicate_match_count,
                    excluded_not_finished_count, excluded_missing_score_count,
                    excluded_invalid_kickoff_count, excluded_statuses
                FROM football_league_result_snapshots
                WHERE league_id = $1 AND season = $2`,
                [leagueId, season],
            );
            const snapshot = snapshots[0];

            if (!snapshot) {
                return null;
            }

            const results: LeagueResult[] = await manager.query(
                `SELECT
                    match_id AS "matchId",
                    kickoff_at AS "kickoffAt",
                    home_club_id AS "homeClubId",
                    home_club_name AS "homeClubName",
                    away_club_id AS "awayClubId",
                    away_club_name AS "awayClubName",
                    home_score AS "homeScore",
                    away_score AS "awayScore"
                FROM football_league_results
                WHERE league_id = $1 AND season = $2
                ORDER BY kickoff_at, match_id`,
                [leagueId, season],
            );

            return {
                league: {
                    leagueId: snapshot.league_id,
                    name: snapshot.league_name,
                    country: snapshot.league_country,
                },
                season: snapshot.season,
                timestamps: {
                    fetchedAt: snapshot.fetched_at,
                    firstStoredAt: snapshot.first_stored_at,
                    storedAt: snapshot.stored_at,
                    resultsChangedAt: snapshot.results_changed_at,
                },
                listing: {
                    providerMatches: snapshot.provider_match_count,
                    duplicateMatches: snapshot.duplicate_match_count,
                    excludedNotFinished: snapshot.excluded_not_finished_count,
                    excludedMissingScore: snapshot.excluded_missing_score_count,
                    excludedInvalidKickoff:
                        snapshot.excluded_invalid_kickoff_count,
                    excludedStatuses: snapshot.excluded_statuses,
                },
                results,
            };
        });
    }
}
