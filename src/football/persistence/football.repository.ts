import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type {
    FootballClub,
    FootballLeague,
    FootballMatchDataset,
    FootballPlayer,
} from '../football-data.types.js';

/**
 * Raised before any database work when the league metadata or the dataset's
 * own records disagree about which league or match they describe.
 */
export class FootballDatasetMismatchError extends Error {
    constructor(
        readonly matchId: string,
        readonly reason: string,
    ) {
        super(`Football dataset rejected for match ${matchId}: ${reason}`);
        this.name = 'FootballDatasetMismatchError';
    }
}

/**
 * Persists one normalised match dataset in a single transaction.
 *
 * Shared records (league, clubs, players) are upserted by provider id. The
 * match-specific snapshot (team statistics, lineups, player statistics) is
 * replaced as a whole, so a re-import leaves exactly the latest provider data
 * and nothing from earlier imports.
 *
 * Imports of the same match are serialised with a transaction-scoped advisory
 * lock, so their snapshot writes can never interleave.
 */
@Injectable()
export class FootballRepository {
    constructor(private readonly dataSource: DataSource) {}

    async saveMatch(
        league: FootballLeague,
        dataset: FootballMatchDataset,
    ): Promise<void> {
        assertConsistent(league, dataset);

        await this.dataSource.transaction(async (manager) => {
            await lockMatch(manager, dataset.match.matchId);
            await upsertLeague(manager, league);
            await upsertClubs(manager, dataset.clubs);
            await upsertPlayers(manager, dataset.players);
            await upsertMatch(manager, dataset);
            await deleteSnapshot(manager, dataset.match.matchId);
            await insertSnapshot(manager, dataset);
        });
    }

    /**
     * Ids of the matches already stored for a league and season. A stored
     * match always has its full snapshot, because saveMatch writes both in
     * one transaction.
     */
    async findIngestedMatchIds(
        leagueId: string,
        season: string,
    ): Promise<Set<string>> {
        const rows: { match_id: string }[] = await this.dataSource.query(
            `SELECT match_id
            FROM football_matches
            WHERE league_id = $1 AND season = $2`,
            [leagueId, season],
        );

        return new Set(rows.map((row) => row.match_id));
    }
}

function assertConsistent(
    league: FootballLeague,
    dataset: FootballMatchDataset,
): void {
    const { matchId, leagueId } = dataset.match;
    const fail = (reason: string): never => {
        throw new FootballDatasetMismatchError(matchId, reason);
    };

    if (league.leagueId !== leagueId) {
        fail(
            `league metadata is for "${league.leagueId}" but the match belongs to "${leagueId}"`,
        );
    }

    // The snapshot is replaced by match id, so a row for any other match
    // would escape that replacement.
    const snapshotRows = [
        ...dataset.teamStats,
        ...dataset.lineups,
        ...dataset.playerStats,
    ];

    const foreign = snapshotRows.find((row) => row.matchId !== matchId);

    if (foreign) {
        fail(`dataset contains a record for match "${foreign.matchId}"`);
    }
}

/**
 * Blocks until no other transaction is importing this match. Released
 * automatically on commit or rollback. A hash collision with another match
 * only causes unnecessary waiting, never incorrect data.
 */
async function lockMatch(
    manager: EntityManager,
    matchId: string,
): Promise<void> {
    await manager.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`football_match:${matchId}`],
    );
}

/*
 * Shared records are written in a stable order (sorted by id) so concurrent
 * imports of different matches lock shared rows in the same order and cannot
 * deadlock. An unchanged row is not rewritten.
 *
 * A null image or country means "not reported by this import", so it never
 * erases a value supplied by an earlier one.
 */

async function upsertLeague(
    manager: EntityManager,
    league: FootballLeague,
): Promise<void> {
    await manager.query(
        `INSERT INTO football_leagues (league_id, name, country)
        VALUES ($1, $2, $3)
        ON CONFLICT (league_id) DO UPDATE SET
            name = EXCLUDED.name,
            country = COALESCE(EXCLUDED.country, football_leagues.country)
        WHERE (football_leagues.name, football_leagues.country)
            IS DISTINCT FROM
            (EXCLUDED.name, COALESCE(EXCLUDED.country, football_leagues.country))`,
        [league.leagueId, league.name, league.country],
    );
}

async function upsertClubs(
    manager: EntityManager,
    clubs: FootballClub[],
): Promise<void> {
    if (clubs.length === 0) {
        return;
    }

    await manager.query(
        `INSERT INTO football_clubs (club_id, name, image_url)
        SELECT r.club_id, r.name, r.image_url
        FROM jsonb_to_recordset($1::jsonb)
            AS r(club_id TEXT, name TEXT, image_url TEXT)
        ON CONFLICT (club_id) DO UPDATE SET
            name = EXCLUDED.name,
            image_url = COALESCE(EXCLUDED.image_url, football_clubs.image_url)
        WHERE (football_clubs.name, football_clubs.image_url)
            IS DISTINCT FROM
            (EXCLUDED.name, COALESCE(EXCLUDED.image_url, football_clubs.image_url))`,
        [
            toJson(
                sortBy(clubs, (club) => club.clubId).map((club) => ({
                    club_id: club.clubId,
                    name: club.name,
                    image_url: club.imageUrl,
                })),
            ),
        ],
    );
}

async function upsertPlayers(
    manager: EntityManager,
    players: FootballPlayer[],
): Promise<void> {
    if (players.length === 0) {
        return;
    }

    await manager.query(
        `INSERT INTO football_players (player_id, name, image_url)
        SELECT r.player_id, r.name, r.image_url
        FROM jsonb_to_recordset($1::jsonb)
            AS r(player_id TEXT, name TEXT, image_url TEXT)
        ON CONFLICT (player_id) DO UPDATE SET
            name = EXCLUDED.name,
            image_url = COALESCE(EXCLUDED.image_url, football_players.image_url)
        WHERE (football_players.name, football_players.image_url)
            IS DISTINCT FROM
            (EXCLUDED.name, COALESCE(EXCLUDED.image_url, football_players.image_url))`,
        [
            toJson(
                sortBy(players, (player) => player.playerId).map(
                    (player) => ({
                        player_id: player.playerId,
                        name: player.name,
                        image_url: player.imageUrl,
                    }),
                ),
            ),
        ],
    );
}

/** ingested_at records when the stored snapshot was last refreshed. */
async function upsertMatch(
    manager: EntityManager,
    { match }: FootballMatchDataset,
): Promise<void> {
    await manager.query(
        `INSERT INTO football_matches (
            match_id,
            league_id,
            season,
            kickoff_at,
            status,
            home_club_id,
            away_club_id,
            home_score,
            away_score
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (match_id) DO UPDATE SET
            league_id = EXCLUDED.league_id,
            season = EXCLUDED.season,
            kickoff_at = EXCLUDED.kickoff_at,
            status = EXCLUDED.status,
            home_club_id = EXCLUDED.home_club_id,
            away_club_id = EXCLUDED.away_club_id,
            home_score = EXCLUDED.home_score,
            away_score = EXCLUDED.away_score,
            ingested_at = NOW()`,
        [
            match.matchId,
            match.leagueId,
            match.season,
            match.kickoffAt.toISOString(),
            match.status,
            match.homeClubId,
            match.awayClubId,
            match.homeScore,
            match.awayScore,
        ],
    );
}

/** Children first: lineups and player statistics reference team statistics. */
async function deleteSnapshot(
    manager: EntityManager,
    matchId: string,
): Promise<void> {
    for (const table of [
        'football_player_stats',
        'football_lineups',
        'football_team_stats',
    ]) {
        await manager.query(`DELETE FROM ${table} WHERE match_id = $1`, [
            matchId,
        ]);
    }
}

/** Parents first: team statistics, then the rows that reference them. */
async function insertSnapshot(
    manager: EntityManager,
    { teamStats, lineups, playerStats }: FootballMatchDataset,
): Promise<void> {
    if (teamStats.length > 0) {
        await manager.query(
            `INSERT INTO football_team_stats (
                match_id,
                club_id,
                formation,
                coach_name,
                lineup_confirmed,
                advanced_stats
            )
            SELECT
                r.match_id,
                r.club_id,
                r.formation,
                r.coach_name,
                r.lineup_confirmed,
                r.advanced_stats
            FROM jsonb_to_recordset($1::jsonb) AS r(
                match_id TEXT,
                club_id TEXT,
                formation TEXT,
                coach_name TEXT,
                lineup_confirmed BOOLEAN,
                advanced_stats JSONB
            )`,
            [
                toJson(
                    teamStats.map((row) => ({
                        match_id: row.matchId,
                        club_id: row.clubId,
                        formation: row.formation,
                        coach_name: row.coachName,
                        lineup_confirmed: row.lineupConfirmed,
                        advanced_stats: row.advancedStats,
                    })),
                ),
            ],
        );
    }

    if (lineups.length > 0) {
        await manager.query(
            `INSERT INTO football_lineups (
                match_id,
                player_id,
                club_id,
                is_starter,
                position_id,
                shirt_number,
                is_captain,
                pitch_x,
                pitch_y
            )
            SELECT
                r.match_id,
                r.player_id,
                r.club_id,
                r.is_starter,
                r.position_id,
                r.shirt_number,
                r.is_captain,
                r.pitch_x,
                r.pitch_y
            FROM jsonb_to_recordset($1::jsonb) AS r(
                match_id TEXT,
                player_id TEXT,
                club_id TEXT,
                is_starter BOOLEAN,
                position_id INTEGER,
                shirt_number TEXT,
                is_captain BOOLEAN,
                pitch_x DOUBLE PRECISION,
                pitch_y DOUBLE PRECISION
            )`,
            [
                toJson(
                    lineups.map((row) => ({
                        match_id: row.matchId,
                        player_id: row.playerId,
                        club_id: row.clubId,
                        is_starter: row.isStarter,
                        position_id: row.positionId,
                        shirt_number: row.shirtNumber,
                        is_captain: row.isCaptain,
                        pitch_x: row.pitchX,
                        pitch_y: row.pitchY,
                    })),
                ),
            ],
        );
    }

    if (playerStats.length > 0) {
        await manager.query(
            `INSERT INTO football_player_stats (
                match_id,
                player_id,
                club_id,
                minutes_played,
                advanced_minutes_played,
                goals,
                assists,
                rating,
                expected_goals,
                expected_assists,
                standard_stats,
                advanced_stats
            )
            SELECT
                r.match_id,
                r.player_id,
                r.club_id,
                r.minutes_played,
                r.advanced_minutes_played,
                r.goals,
                r.assists,
                r.rating,
                r.expected_goals,
                r.expected_assists,
                r.standard_stats,
                r.advanced_stats
            FROM jsonb_to_recordset($1::jsonb) AS r(
                match_id TEXT,
                player_id TEXT,
                club_id TEXT,
                minutes_played INTEGER,
                advanced_minutes_played INTEGER,
                goals INTEGER,
                assists INTEGER,
                rating DOUBLE PRECISION,
                expected_goals DOUBLE PRECISION,
                expected_assists DOUBLE PRECISION,
                standard_stats JSONB,
                advanced_stats JSONB
            )`,
            [
                toJson(
                    playerStats.map((row) => ({
                        match_id: row.matchId,
                        player_id: row.playerId,
                        club_id: row.clubId,
                        minutes_played: row.minutesPlayed,
                        advanced_minutes_played: row.advancedMinutesPlayed,
                        goals: row.goals,
                        assists: row.assists,
                        rating: row.rating,
                        expected_goals: row.expectedGoals,
                        expected_assists: row.expectedAssists,
                        standard_stats: row.standardStats,
                        advanced_stats: row.advancedStats,
                    })),
                ),
            ],
        );
    }
}

/**
 * Rows are sent as one JSON array per statement and expanded with
 * jsonb_to_recordset, keeping every statement to a single bound parameter
 * whatever the row count. JSON null becomes SQL NULL.
 */
function toJson(rows: object[]): string {
    return JSON.stringify(rows);
}

function sortBy<T>(items: T[], key: (item: T) => string): T[] {
    return [...items].sort((a, b) =>
        key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0,
    );
}
