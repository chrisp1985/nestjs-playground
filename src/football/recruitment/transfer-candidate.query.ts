import type { FootballClub } from '../football-data.types.js';
import {
  PROVISIONAL_POSITION_MAP,
  type ObservedPosition,
} from '../squad/position-mapping.js';
import {
  aggregateAlias,
  appearanceSource,
  appearancesCte,
  decodeMinutesTotal,
  decodePlayerAggregateRow,
  minutesTotalColumns,
  playerAggregateSelect,
  quote,
  SqlParameters,
  type MultiLeagueAggregationScope,
  type PlayerAggregate,
  type SqlQuery,
} from '../statistics/player-aggregation.query.js';
import type { MinutesTotal } from '../statistics/player-metrics.js';
import type { MetricFilterOperator } from './transfer-candidate.dto.js';
import type { ValidatedTransferCandidateSearch } from './transfer-candidate.validation.js';

/*
 * Builds the PostgreSQL for transfer candidate search and decodes its rows.
 * Pure: no database access.
 *
 * The search embeds the shared `appearances` CTE and aggregate SELECT
 * (player-aggregation.query.ts), so candidates are aggregated exactly as
 * player statistics and squad analysis aggregate them, then filters, sorts
 * and limits them in PostgreSQL. Only the returned page leaves the database.
 *
 * Every request value is a bound parameter. The only text spliced into SQL
 * is catalogue aliases (checked by `quote`), fixed operator and direction
 * templates selected by validated enum values, and fixed SQL written here.
 */

// --- Search ------------------------------------------------------------------

/** One returned page row, plus the search-wide counts. */
export interface CandidateSearchRows {
  /** Players meeting every criterion except the club exclusion. */
  totalEligible: number;
  excludedByClub: number;
  excludedWithAmbiguousClubEvidence: number;
  /** Players with at least one appearance in scope, before filtering. */
  playersInScope: number;
  candidates: CandidateRow[];
}

export interface CandidateRow {
  rank: number;
  playerId: string;
  name: string;
  imageUrl: string | null;
  sortValue: number | null;
  aggregate: PlayerAggregate;
}

const COMPARISONS: Readonly<
  Record<MetricFilterOperator, (column: string, value: string) => string>
> = {
  gt: (column, value) => `${column} > ${value}`,
  gte: (column, value) => `${column} >= ${value}`,
  lt: (column, value) => `${column} < ${value}`,
  lte: (column, value) => `${column} <= ${value}`,
  // Aggregates such as per-90 and averages are computed in floating point,
  // so equality allows a relative tolerance of 1e-9.
  eq: (column, value) =>
    `ABS(${column} - ${value}) <= 1e-9 * GREATEST(1.0, ABS(${value}))`,
};

const DIRECTIONS = { asc: 'ASC', desc: 'DESC' } as const;

/** Provider position ids of the requested observed positions. */
export function positionIdsFor(
  positions: readonly ObservedPosition[],
): number[] {
  return [...PROVISIONAL_POSITION_MAP]
    .filter(([, position]) => positions.includes(position))
    .map(([id]) => id)
    .sort((a, b) => a - b);
}

export function searchScope(
  search: ValidatedTransferCandidateSearch,
  playerIds: readonly string[] | null = null,
): MultiLeagueAggregationScope {
  return {
    season: search.criteria.season,
    leagueIds: search.criteria.leagueIds,
    clubId: null,
    playerIds,
  };
}

/**
 * One statement: aggregate every player in scope, keep those meeting every
 * criterion, count them, and return the sorted, limited page. A one-row
 * summary is left-joined to the page so the counts are returned even when
 * the page is empty.
 */
export function buildCandidateSearchQuery(
  search: ValidatedTransferCandidateSearch,
): SqlQuery {
  const { criteria } = search;
  const parameters = new SqlParameters();
  const column = (alias: string) => `pa.${quote(alias)}`;

  const conditions = [
    // Missing minutes count as zero: they can never meet a positive minimum.
    `COALESCE(${column(aggregateAlias('minutesPlayed', 'total'))}, 0) >= ${parameters.bind(criteria.minMinutes, 'int')}`,
  ];

  for (const filter of search.metricFilters) {
    const value = column(filter.definition.valueAlias);

    // A missing value never satisfies a filter, whatever the operator.
    conditions.push(
      `(${value} IS NOT NULL AND ${COMPARISONS[filter.operator](
        value,
        parameters.bind(filter.value, 'double precision'),
      )})`,
    );
  }

  for (const requirement of search.coverageRequirements) {
    const coverage = requirement.definition.coverage!;

    if (requirement.minMatches !== null) {
      conditions.push(
        `${column(coverage.matchesAlias)} >= ${parameters.bind(requirement.minMatches, 'int')}`,
      );
    }

    if (requirement.minMinutes !== null && coverage.minutesAlias !== null) {
      conditions.push(
        `${column(coverage.minutesAlias)} >= ${parameters.bind(requirement.minMinutes, 'int')}`,
      );
    }
  }

  if (criteria.positions !== null) {
    // Any start in scope at a requested position: primary or secondary.
    conditions.push(`EXISTS (
            SELECT 1 FROM appearances pos
            WHERE pos.player_id = pa."playerId"
                AND pos.is_starter IS TRUE
                AND pos.position_id = ANY(${parameters.bind(positionIdsFor(criteria.positions), 'int[]')})
        )`);
  }

  const appearances = appearancesCte(searchScope(search), parameters);

  let latestClubCtes = '';
  let exclusionColumns = `FALSE AS "excluded",
        FALSE AS "ambiguousLatestClub"`;
  let latestClubJoin = '';

  if (criteria.excludeClubId !== null) {
    // The most recent club is read from every league in the season, not
    // only the recruitment leagues: a player who has since appeared for the
    // excluded club elsewhere is still excluded.
    const seasonSource = appearanceSource(
      {
        season: criteria.season,
        leagueIds: null,
        clubId: null,
        playerIds: null,
      },
      parameters,
    );
    const excluded = parameters.bind(criteria.excludeClubId, 'text');

    latestClubCtes = `,
season_appearances AS (
    SELECT s.player_id, s.club_id, m.kickoff_at
    ${seasonSource}
),
latest_clubs AS (
    SELECT x.player_id, array_agg(DISTINCT x.club_id ORDER BY x.club_id) AS club_ids
    FROM (
        SELECT sa.player_id, sa.club_id, sa.kickoff_at,
            MAX(sa.kickoff_at) OVER (PARTITION BY sa.player_id) AS latest
        FROM season_appearances sa
    ) x
    WHERE x.kickoff_at = x.latest
    GROUP BY x.player_id
)`;
    // Ambiguous evidence (several clubs at the latest kick-off) including
    // the excluded club is treated as "may be at the excluded club".
    exclusionColumns = `COALESCE(${excluded} = ANY(lc.club_ids), FALSE) AS "excluded",
        COALESCE(cardinality(lc.club_ids) > 1, FALSE) AS "ambiguousLatestClub"`;
    latestClubJoin = `
    LEFT JOIN latest_clubs lc ON lc.player_id = pa."playerId"`;
  }

  const sortColumn = `m.${quote(search.sort.definition.valueAlias)}`;
  const order = `${sortColumn} ${DIRECTIONS[search.sort.direction]} NULLS LAST,
        m.${quote(aggregateAlias('minutesPlayed', 'total'))} DESC NULLS LAST,
        m."playerId" COLLATE "C" ASC`;

  return {
    sql: `WITH ${appearances},
player_aggregates AS (
${playerAggregateSelect()}
)${latestClubCtes},
matched AS (
    SELECT
        pa.*,
        p.name AS "name",
        p.image_url AS "imageUrl",
        ${exclusionColumns}
    FROM player_aggregates pa
    JOIN football_players p ON p.player_id = pa."playerId"${latestClubJoin}
    WHERE ${conditions.join('\n        AND ')}
),
summary AS (
    SELECT
        COUNT(*) FILTER (WHERE NOT "excluded")::int AS "totalEligible",
        COUNT(*) FILTER (WHERE "excluded")::int AS "excludedByClub",
        COUNT(*) FILTER (WHERE "excluded" AND "ambiguousLatestClub")::int
            AS "excludedWithAmbiguousClubEvidence",
        (SELECT COUNT(*) FROM player_aggregates)::int AS "playersInScope"
    FROM matched
),
page AS (
    SELECT
        m.*,
        ${sortColumn} AS "sortValue",
        ROW_NUMBER() OVER (ORDER BY ${order})::int AS "rank"
    FROM matched m
    WHERE NOT m."excluded"
    ORDER BY ${order}
    LIMIT ${parameters.bind(criteria.limit, 'int')}
)
SELECT summary.*, page.*
FROM summary
LEFT JOIN page ON TRUE
ORDER BY page."rank"`,
    parameters: parameters.values,
  };
}

// --- Scope coverage ----------------------------------------------------------

export interface LeagueCoverageRow {
  leagueId: string;
  name: string;
  matches: number;
  earliestKickoffAt: Date;
  latestKickoffAt: Date;
  matchesWithPlayerStatistics: number;
  matchesWithAdvancedStatistics: number;
  matchesWithLineups: number;
}

/** Ingested matches per league in the season and recruitment leagues. */
export function buildScopeCoverageQuery(
  search: ValidatedTransferCandidateSearch,
): SqlQuery {
  const parameters = new SqlParameters();
  const conditions = [
    `m.season = ${parameters.bind(search.criteria.season, 'text')}`,
  ];

  if (search.criteria.leagueIds !== null) {
    conditions.push(
      `m.league_id = ANY(${parameters.bind(search.criteria.leagueIds, 'text[]')})`,
    );
  }

  return {
    sql: `SELECT
    m.league_id AS "leagueId",
    lg.name AS "name",
    COUNT(*)::int AS "matches",
    MIN(m.kickoff_at) AS "earliestKickoffAt",
    MAX(m.kickoff_at) AS "latestKickoffAt",
    COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM football_player_stats s WHERE s.match_id = m.match_id
    ))::int AS "matchesWithPlayerStatistics",
    COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM football_player_stats s
        WHERE s.match_id = m.match_id AND s.advanced_stats IS NOT NULL
    ))::int AS "matchesWithAdvancedStatistics",
    COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM football_lineups l WHERE l.match_id = m.match_id
    ))::int AS "matchesWithLineups"
FROM football_matches m
JOIN football_leagues lg ON lg.league_id = m.league_id
WHERE ${conditions.join('\n    AND ')}
GROUP BY m.league_id, lg.name
ORDER BY m.league_id`,
    parameters: parameters.values,
  };
}

export function buildClubLookupQuery(clubId: string): SqlQuery {
  return {
    sql: `SELECT club_id AS "clubId", name AS "name", image_url AS "imageUrl"
FROM football_clubs
WHERE club_id = $1::text`,
    parameters: [clubId],
  };
}

// --- Candidate details (returned page only) ----------------------------------

export interface CandidateLeagueRow {
  playerId: string;
  leagueId: string;
  name: string;
  appearances: number;
  starts: number;
  minutesPlayed: MinutesTotal;
}

/** One row per returned player and league they appeared in, in scope. */
export function buildCandidateLeaguesQuery(
  search: ValidatedTransferCandidateSearch,
  playerIds: readonly string[],
): SqlQuery {
  const parameters = new SqlParameters();
  const cte = appearancesCte(searchScope(search, playerIds), parameters);

  return {
    sql: `WITH ${cte}
SELECT
    a.player_id AS "playerId",
    a.league_id AS "leagueId",
    lg.name AS "name",
    COUNT(*)::int AS "appearances",
    COUNT(*) FILTER (WHERE a.is_starter IS TRUE)::int AS "starts",
    ${minutesTotalColumns('minutes_played', 'minutesPlayed').join(',\n    ')}
FROM appearances a
JOIN football_leagues lg ON lg.league_id = a.league_id
GROUP BY a.player_id, a.league_id, lg.name
ORDER BY a.player_id, a.league_id`,
    parameters: parameters.values,
  };
}

/**
 * Starting slots of the returned players within the scope. Drawn from the
 * same appearances as the aggregate, so slots and `starts` agree, and each
 * slot keeps the club it was for (a player's stints at different clubs).
 */
export function buildCandidateStartingSlotsQuery(
  search: ValidatedTransferCandidateSearch,
  playerIds: readonly string[],
): SqlQuery {
  const parameters = new SqlParameters();
  const cte = appearancesCte(searchScope(search, playerIds), parameters);

  return {
    sql: `WITH ${cte}
SELECT
    a.match_id AS "matchId",
    a.player_id AS "playerId",
    a.position_id AS "positionId",
    t.formation AS "formation",
    a.kickoff_at AS "kickoffAt"
FROM appearances a
LEFT JOIN football_team_stats t
    ON t.match_id = a.match_id AND t.club_id = a.club_id
WHERE a.is_starter IS TRUE
ORDER BY a.kickoff_at, a.match_id, a.player_id`,
    parameters: parameters.values,
  };
}

export interface RecentAppearanceRow {
  playerId: string;
  matchId: string;
  kickoffAt: Date;
  clubId: string;
  clubName: string;
  clubImageUrl: string | null;
  leagueId: string;
  leagueName: string;
  withinRecruitmentLeagues: boolean;
  /** At the player's latest kick-off in the season, in any league. */
  isLatestInSeason: boolean;
  /** At the player's latest kick-off within the recruitment leagues. */
  isLatestInScope: boolean;
}

/**
 * The returned players' appearances at their latest kick-off in the season
 * (any league: the most recent observed club) and at their latest kick-off in
 * the recruitment leagues. More than one row per kind means several
 * appearances at the same kick-off time, which is reported, not resolved.
 */
export function buildRecentAppearancesQuery(
  search: ValidatedTransferCandidateSearch,
  playerIds: readonly string[],
): SqlQuery {
  const parameters = new SqlParameters();
  const inScope =
    search.criteria.leagueIds === null
      ? 'TRUE'
      : `m.league_id = ANY(${parameters.bind(search.criteria.leagueIds, 'text[]')})`;
  const source = appearanceSource(
    {
      season: search.criteria.season,
      leagueIds: null,
      clubId: null,
      playerIds,
    },
    parameters,
  );

  return {
    sql: `WITH season_appearances AS (
    SELECT s.match_id, s.player_id, s.club_id, m.league_id, m.kickoff_at,
        ${inScope} AS in_scope
    ${source}
),
ranked AS (
    SELECT sa.*,
        MAX(sa.kickoff_at) OVER w AS latest_in_season,
        MAX(sa.kickoff_at) FILTER (WHERE sa.in_scope) OVER w AS latest_in_scope
    FROM season_appearances sa
    WINDOW w AS (PARTITION BY sa.player_id)
)
SELECT
    r.player_id AS "playerId",
    r.match_id AS "matchId",
    r.kickoff_at AS "kickoffAt",
    r.club_id AS "clubId",
    c.name AS "clubName",
    c.image_url AS "clubImageUrl",
    r.league_id AS "leagueId",
    lg.name AS "leagueName",
    r.in_scope AS "withinRecruitmentLeagues",
    r.kickoff_at = r.latest_in_season AS "isLatestInSeason",
    COALESCE(r.kickoff_at = r.latest_in_scope, FALSE) AS "isLatestInScope"
FROM ranked r
JOIN football_clubs c ON c.club_id = r.club_id
JOIN football_leagues lg ON lg.league_id = r.league_id
WHERE r.kickoff_at = r.latest_in_season OR r.kickoff_at = r.latest_in_scope
ORDER BY r.player_id, r.kickoff_at DESC, r.club_id, r.match_id`,
    parameters: parameters.values,
  };
}

// --- Decoding ----------------------------------------------------------------

type Row = Record<string, unknown>;

export function decodeCandidateSearchRows(rows: Row[]): CandidateSearchRows {
  const summary = rows[0];

  if (!summary) {
    throw new Error('The candidate search returned no summary row');
  }

  return {
    totalEligible: int(summary.totalEligible),
    excludedByClub: int(summary.excludedByClub),
    excludedWithAmbiguousClubEvidence: int(
      summary.excludedWithAmbiguousClubEvidence,
    ),
    playersInScope: int(summary.playersInScope),
    // An empty page is a single summary row with null page columns.
    candidates: rows
      .filter((row) => row.playerId != null)
      .map((row) => ({
        rank: int(row.rank),
        playerId: text(row.playerId),
        name: text(row.name),
        imageUrl: nullableText(row.imageUrl),
        sortValue: nullableNumber(row.sortValue),
        aggregate: decodePlayerAggregateRow(row),
      })),
  };
}

export function decodeClubRow(row: Row): FootballClub {
  return {
    clubId: text(row.clubId),
    name: text(row.name),
    imageUrl: nullableText(row.imageUrl),
  };
}

export function decodeLeagueCoverageRow(row: Row): LeagueCoverageRow {
  return {
    leagueId: text(row.leagueId),
    name: text(row.name),
    matches: int(row.matches),
    earliestKickoffAt: date(row.earliestKickoffAt),
    latestKickoffAt: date(row.latestKickoffAt),
    matchesWithPlayerStatistics: int(row.matchesWithPlayerStatistics),
    matchesWithAdvancedStatistics: int(row.matchesWithAdvancedStatistics),
    matchesWithLineups: int(row.matchesWithLineups),
  };
}

export function decodeCandidateLeagueRow(row: Row): CandidateLeagueRow {
  return {
    playerId: text(row.playerId),
    leagueId: text(row.leagueId),
    name: text(row.name),
    appearances: int(row.appearances),
    starts: int(row.starts),
    minutesPlayed: decodeMinutesTotal(row, 'minutesPlayed'),
  };
}

export function decodeRecentAppearanceRow(row: Row): RecentAppearanceRow {
  return {
    playerId: text(row.playerId),
    matchId: text(row.matchId),
    kickoffAt: date(row.kickoffAt),
    clubId: text(row.clubId),
    clubName: text(row.clubName),
    clubImageUrl: nullableText(row.clubImageUrl),
    leagueId: text(row.leagueId),
    leagueName: text(row.leagueName),
    withinRecruitmentLeagues: bool(row.withinRecruitmentLeagues),
    isLatestInSeason: bool(row.isLatestInSeason),
    isLatestInScope: bool(row.isLatestInScope),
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

function nullableNumber(value: unknown): number | null {
  if (value == null) {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    throw new TypeError(`Expected a finite number, received ${String(value)}`);
  }

  return parsed;
}

function int(value: unknown): number {
  const parsed = nullableNumber(value);

  if (parsed === null || !Number.isInteger(parsed)) {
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
