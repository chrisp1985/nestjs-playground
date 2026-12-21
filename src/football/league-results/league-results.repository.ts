import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { LeagueResultsSnapshotError } from './league-results.selection.js';
import type {
    LeagueResultsSaveOutcome,
    LeagueResultsSnapshot,
} from './league-results.types.js';

/**
 * Stores league results snapshots, one transaction per league season.
 *
 * The stored results become exactly the snapshot's: new matches are added,
 * changed ones updated and matches the provider no longer lists removed.
 * Re-storing the same listing changes no result row, so the run is
 * idempotent. Writes only the league results tables.
 *
 * Runs for the same league season are serialised with a transaction-scoped
 * advisory lock, and a snapshot fetched before the stored one is ignored, so
 * an older listing can never overwrite a newer one.
 */
@Injectable()
export class LeagueResultsRepository {
    constructor(private readonly dataSource: DataSource) {}

    async saveSnapshot(
        snapshot: LeagueResultsSnapshot,
    ): Promise<LeagueResultsSaveOutcome> {
        const { league, season } = snapshot;

        return this.dataSource.transaction(async (manager) => {
            await manager.query(
                `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
                [`football_league_results:${league.leagueId}:${season}`],
            );

            const stored: { fetched_at: Date; result_count: number }[] =
                await manager.query(
                    `SELECT fetched_at, result_count
                    FROM football_league_result_snapshots
                    WHERE league_id = $1 AND season = $2`,
                    [league.leagueId, season],
                );
            const current = stored[0];

            if (current && current.fetched_at > snapshot.fetchedAt) {
                return { status: 'stale', storedFetchedAt: current.fetched_at };
            }

            // An empty listing for a season with stored results is far more
            // likely a provider fault than every result being withdrawn.
            if (current && current.result_count > 0 && snapshot.results.length === 0) {
                throw new LeagueResultsSnapshotError(
                    `the provider listed no results for league ${league.leagueId} season ${season}, ` +
                        `which has ${current.result_count} stored; the stored results were kept`,
                );
            }

            await upsertSnapshot(manager, snapshot);

            const written = await upsertResults(manager, snapshot);
            const removed = await removeUnlisted(manager, snapshot);
            const inserted = written.filter((row) => row.inserted).length;
            const updated = written.length - inserted;

            if (current && (written.length > 0 || removed > 0)) {
                await manager.query(
                    `UPDATE football_league_result_snapshots
                    SET results_changed_at = NOW()
                    WHERE league_id = $1 AND season = $2`,
                    [league.leagueId, season],
                );
            }

            return {
                status: 'stored',
                inserted,
                updated,
                unchanged: snapshot.results.length - written.length,
                removed,
            };
        });
    }
}

async function upsertSnapshot(
    manager: EntityManager,
    { league, season, fetchedAt, listing, results }: LeagueResultsSnapshot,
): Promise<void> {
    await manager.query(
        `INSERT INTO football_league_result_snapshots (
            league_id, season, league_name, league_country, fetched_at,
            provider_match_count, duplicate_match_count,
            excluded_not_finished_count, excluded_missing_score_count,
            excluded_invalid_kickoff_count, excluded_statuses, result_count
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
        ON CONFLICT (league_id, season) DO UPDATE SET
            league_name = EXCLUDED.league_name,
            league_country = COALESCE(
                EXCLUDED.league_country,
                football_league_result_snapshots.league_country
            ),
            fetched_at = EXCLUDED.fetched_at,
            stored_at = NOW(),
            provider_match_count = EXCLUDED.provider_match_count,
            duplicate_match_count = EXCLUDED.duplicate_match_count,
            excluded_not_finished_count = EXCLUDED.excluded_not_finished_count,
            excluded_missing_score_count = EXCLUDED.excluded_missing_score_count,
            excluded_invalid_kickoff_count = EXCLUDED.excluded_invalid_kickoff_count,
            excluded_statuses = EXCLUDED.excluded_statuses,
            result_count = EXCLUDED.result_count`,
        [
            league.leagueId,
            season,
            league.name,
            league.country,
            fetchedAt,
            listing.providerMatches,
            listing.duplicateMatches,
            listing.excludedNotFinished,
            listing.excludedMissingScore,
            listing.excludedInvalidKickoff,
            JSON.stringify(listing.excludedStatuses),
            results.length,
        ],
    );
}

/** Returns one row per result inserted or changed; unchanged rows are not rewritten. */
async function upsertResults(
    manager: EntityManager,
    { league, season, results }: LeagueResultsSnapshot,
): Promise<{ inserted: boolean }[]> {
    if (results.length === 0) {
        return [];
    }

    return manager.query(
        `INSERT INTO football_league_results AS stored (
            league_id, season, match_id, kickoff_at,
            home_club_id, home_club_name, away_club_id, away_club_name,
            home_score, away_score
        )
        SELECT
            $1, $2, r.match_id, r.kickoff_at,
            r.home_club_id, r.home_club_name, r.away_club_id, r.away_club_name,
            r.home_score, r.away_score
        FROM jsonb_to_recordset($3::jsonb) AS r(
            match_id TEXT, kickoff_at TIMESTAMPTZ,
            home_club_id TEXT, home_club_name TEXT,
            away_club_id TEXT, away_club_name TEXT,
            home_score INTEGER, away_score INTEGER
        )
        ORDER BY r.match_id
        ON CONFLICT (league_id, season, match_id) DO UPDATE SET
            kickoff_at = EXCLUDED.kickoff_at,
            home_club_id = EXCLUDED.home_club_id,
            home_club_name = EXCLUDED.home_club_name,
            away_club_id = EXCLUDED.away_club_id,
            away_club_name = EXCLUDED.away_club_name,
            home_score = EXCLUDED.home_score,
            away_score = EXCLUDED.away_score,
            updated_at = NOW()
        WHERE (
            stored.kickoff_at, stored.home_club_id, stored.home_club_name,
            stored.away_club_id, stored.away_club_name,
            stored.home_score, stored.away_score
        ) IS DISTINCT FROM (
            EXCLUDED.kickoff_at, EXCLUDED.home_club_id, EXCLUDED.home_club_name,
            EXCLUDED.away_club_id, EXCLUDED.away_club_name,
            EXCLUDED.home_score, EXCLUDED.away_score
        )
        RETURNING (xmax = 0) AS inserted`,
        [
            league.leagueId,
            season,
            JSON.stringify(
                results.map((result) => ({
                    match_id: result.matchId,
                    kickoff_at: result.kickoffAt.toISOString(),
                    home_club_id: result.homeClubId,
                    home_club_name: result.homeClubName,
                    away_club_id: result.awayClubId,
                    away_club_name: result.awayClubName,
                    home_score: result.homeScore,
                    away_score: result.awayScore,
                })),
            ),
        ],
    );
}

async function removeUnlisted(
    manager: EntityManager,
    { league, season, results }: LeagueResultsSnapshot,
): Promise<number> {
    // TypeORM's Postgres driver returns [rows, affected count] for DELETE.
    const [, removed]: [unknown[], number] = await manager.query(
        `DELETE FROM football_league_results
        WHERE league_id = $1
            AND season = $2
            AND NOT (match_id = ANY($3::text[]))`,
        [league.leagueId, season, results.map((result) => result.matchId)],
    );

    return removed;
}
