import {
  APPEARANCE_PREDICATE,
  type SqlQuery,
} from '../statistics/player-aggregation.query.js';

/*
 * Builds the PostgreSQL for squad analysis and decodes its rows. Pure: no
 * database access. Every caller-supplied value is a bound parameter.
 *
 * Every query starts from `club_matches`: the ingested matches in scope in
 * which the club played. Player rows are then restricted to the club itself
 * (club_id), so a player's matches for any other club never count, and
 * matches outside the season or league never count either.
 *
 * Joins are on full primary keys: football_lineups and football_player_stats
 * on (match_id, player_id), football_team_stats on (match_id, club_id), and
 * football_matches / football_players on their ids. Each source row therefore
 * contributes exactly one row.
 */

export interface SquadAnalysisSqlScope {
  clubId: string;
  season: string;
  leagueId: string | null;
}

/** One ingested match in scope in which the club played. */
export interface ClubMatchRow {
  matchId: string;
  leagueId: string;
  kickoffAt: Date;
  hasTeamStatistics: boolean;
  formation: string | null;
  hasLineups: boolean;
  hasPlayerStatistics: boolean;
}

/** One player named in at least one of the club's matchday squads. */
export interface SquadMemberRow {
  playerId: string;
  name: string;
  imageUrl: string | null;
  matchdaySquads: number;
  /** Matchday squads without an appearance (by APPEARANCE_PREDICATE). */
  withoutAppearance: number;
  withoutLineupEntry: number;
  withoutPlayerStatistics: number;
  mostRecentNamedAt: Date;
  mostRecentAppearanceAt: Date | null;
}

/** One starting line-up slot. */
export interface StartingSlotRow {
  matchId: string;
  playerId: string;
  positionId: number | null;
  formation: string | null;
  kickoffAt: Date;
}

/**
 * `club_matches`, binding the club as $1, the season as $2 and, when set, the
 * league as $3.
 */
function clubMatchesCte(scope: SquadAnalysisSqlScope): {
  cte: string;
  parameters: unknown[];
} {
  const parameters: unknown[] = [scope.clubId, scope.season];
  const conditions = [
    `m.season = $2::text`,
    `(m.home_club_id = $1::text OR m.away_club_id = $1::text)`,
  ];

  if (scope.leagueId !== null) {
    parameters.push(scope.leagueId);
    conditions.push(`m.league_id = $3::text`);
  }

  return {
    cte: `WITH club_matches AS (
    SELECT m.match_id, m.league_id, m.kickoff_at
    FROM football_matches m
    WHERE ${conditions.join('\n        AND ')}
)`,
    parameters,
  };
}

export function buildClubMatchesQuery(scope: SquadAnalysisSqlScope): SqlQuery {
  const { cte, parameters } = clubMatchesCte(scope);

  return {
    sql: `${cte}
SELECT
    cm.match_id AS "matchId",
    cm.league_id AS "leagueId",
    cm.kickoff_at AS "kickoffAt",
    t.match_id IS NOT NULL AS "hasTeamStatistics",
    t.formation AS "formation",
    EXISTS (
        SELECT 1 FROM football_lineups l
        WHERE l.match_id = cm.match_id AND l.club_id = $1::text
    ) AS "hasLineups",
    EXISTS (
        SELECT 1 FROM football_player_stats s
        WHERE s.match_id = cm.match_id AND s.club_id = $1::text
    ) AS "hasPlayerStatistics"
FROM club_matches cm
LEFT JOIN football_team_stats t
    ON t.match_id = cm.match_id AND t.club_id = $1::text
ORDER BY cm.kickoff_at, cm.match_id`,
    parameters,
  };
}

/**
 * One row per player named in the club's matchday squads. A matchday squad
 * entry is a line-up entry, a player statistics record, or both (full join on
 * the shared primary key). Appearances use the same predicate as the shared
 * player aggregation, and like it require a player statistics record.
 */
export function buildSquadMembersQuery(scope: SquadAnalysisSqlScope): SqlQuery {
  const { cte, parameters } = clubMatchesCte(scope);

  return {
    sql: `${cte},
club_stats AS (
    SELECT s.match_id, s.player_id, s.minutes_played, s.advanced_minutes_played
    FROM football_player_stats s
    JOIN club_matches cm ON cm.match_id = s.match_id
    WHERE s.club_id = $1::text
),
club_lineups AS (
    SELECT l.match_id, l.player_id, l.is_starter
    FROM football_lineups l
    JOIN club_matches cm ON cm.match_id = l.match_id
    WHERE l.club_id = $1::text
),
entries AS (
    SELECT
        COALESCE(s.match_id, l.match_id) AS match_id,
        COALESCE(s.player_id, l.player_id) AS player_id,
        s.player_id IS NOT NULL AS has_statistics,
        l.player_id IS NOT NULL AS has_lineup,
        (s.player_id IS NOT NULL AND ${APPEARANCE_PREDICATE}) AS appeared
    FROM club_stats s
    FULL JOIN club_lineups l
        ON l.match_id = s.match_id AND l.player_id = s.player_id
)
SELECT
    e.player_id AS "playerId",
    p.name AS "name",
    p.image_url AS "imageUrl",
    COUNT(*)::int AS "matchdaySquads",
    COUNT(*) FILTER (WHERE NOT e.appeared)::int AS "withoutAppearance",
    COUNT(*) FILTER (WHERE NOT e.has_lineup)::int AS "withoutLineupEntry",
    COUNT(*) FILTER (WHERE NOT e.has_statistics)::int AS "withoutPlayerStatistics",
    MAX(cm.kickoff_at) AS "mostRecentNamedAt",
    MAX(cm.kickoff_at) FILTER (WHERE e.appeared) AS "mostRecentAppearanceAt"
FROM entries e
JOIN club_matches cm ON cm.match_id = e.match_id
JOIN football_players p ON p.player_id = e.player_id
GROUP BY e.player_id, p.name, p.image_url
ORDER BY e.player_id`,
    parameters,
  };
}

/** One row per starting slot the club filled, with its formation. */
export function buildStartingSlotsQuery(
  scope: SquadAnalysisSqlScope,
): SqlQuery {
  const { cte, parameters } = clubMatchesCte(scope);

  return {
    sql: `${cte}
SELECT
    l.match_id AS "matchId",
    l.player_id AS "playerId",
    l.position_id AS "positionId",
    t.formation AS "formation",
    cm.kickoff_at AS "kickoffAt"
FROM football_lineups l
JOIN club_matches cm ON cm.match_id = l.match_id
LEFT JOIN football_team_stats t
    ON t.match_id = l.match_id AND t.club_id = l.club_id
WHERE l.club_id = $1::text
    AND l.is_starter IS TRUE
ORDER BY cm.kickoff_at, l.match_id, l.player_id`,
    parameters,
  };
}

// --- Decoding ----------------------------------------------------------------

type Row = Record<string, unknown>;

export function decodeClubMatchRow(row: Row): ClubMatchRow {
  return {
    matchId: text(row.matchId),
    leagueId: text(row.leagueId),
    kickoffAt: date(row.kickoffAt),
    hasTeamStatistics: bool(row.hasTeamStatistics),
    formation: nullableText(row.formation),
    hasLineups: bool(row.hasLineups),
    hasPlayerStatistics: bool(row.hasPlayerStatistics),
  };
}

export function decodeSquadMemberRow(row: Row): SquadMemberRow {
  return {
    playerId: text(row.playerId),
    name: text(row.name),
    imageUrl: nullableText(row.imageUrl),
    matchdaySquads: int(row.matchdaySquads),
    withoutAppearance: int(row.withoutAppearance),
    withoutLineupEntry: int(row.withoutLineupEntry),
    withoutPlayerStatistics: int(row.withoutPlayerStatistics),
    mostRecentNamedAt: date(row.mostRecentNamedAt),
    mostRecentAppearanceAt:
      row.mostRecentAppearanceAt == null
        ? null
        : date(row.mostRecentAppearanceAt),
  };
}

export function decodeStartingSlotRow(row: Row): StartingSlotRow {
  return {
    matchId: text(row.matchId),
    playerId: text(row.playerId),
    positionId: row.positionId == null ? null : int(row.positionId),
    formation: nullableText(row.formation),
    kickoffAt: date(row.kickoffAt),
  };
}

function text(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError(`Expected a string, received ${String(value)}`);
  }

  return value;
}

function nullableText(value: unknown): string | null {
  return value == null ? null : text(value);
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`Expected a boolean, received ${String(value)}`);
  }

  return value;
}

function int(value: unknown): number {
  const parsed = Number(value);

  if (value === null || value === undefined || !Number.isInteger(parsed)) {
    throw new TypeError(`Expected an integer, received ${String(value)}`);
  }

  return parsed;
}

function date(value: unknown): Date {
  const parsed = value instanceof Date ? value : new Date(String(value));

  if (Number.isNaN(parsed.getTime())) {
    throw new TypeError(`Expected a timestamp, received ${String(value)}`);
  }

  return parsed;
}
