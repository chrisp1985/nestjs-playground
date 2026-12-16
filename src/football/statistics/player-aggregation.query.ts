import {
  ADDITIVE_METRICS,
  AVERAGE_METRICS,
  minutesBasisOf,
  WEIGHTED_AVERAGE_METRICS,
  type AdditiveMetricKey,
  type AdditiveStatistic,
  type AverageMetricKey,
  type AverageStatistic,
  type MetricSource,
  type MinutesBasis,
  type MinutesTotal,
  type WeightedAverageMetricKey,
  type WeightedAverageStatistic,
} from './player-metrics.js';

/*
 * Builds the PostgreSQL that aggregates player statistics across matches, and
 * decodes its rows. Pure: no database access. Every caller-supplied value is a
 * bound parameter; the only text spliced into SQL comes from the metric
 * catalogue and is checked to be a plain identifier.
 *
 * Joins are on full primary keys (football_matches.match_id and
 * football_lineups (match_id, player_id)), so each football_player_stats row
 * stays exactly one row and nothing is counted twice.
 */

/** Which matches and players to aggregate. */
export interface PlayerAggregationScope {
  season: string;
  leagueId: string | null;
  /** The club the player represented in the match. */
  clubId: string | null;
  /** Null aggregates every player in scope. */
  playerIds: readonly string[] | null;
}

/**
 * Like PlayerAggregationScope, but over any number of leagues. Used by
 * searches that span several competitions (transfer candidate search).
 */
export interface MultiLeagueAggregationScope {
  season: string;
  /** Null: every league. An empty list matches nothing. */
  leagueIds: readonly string[] | null;
  clubId: string | null;
  playerIds: readonly string[] | null;
}

export type AppearanceScope =
  PlayerAggregationScope | MultiLeagueAggregationScope;

export interface SqlQuery {
  sql: string;
  parameters: unknown[];
}

/** The only casts a bound parameter may carry. */
export type SqlParameterType =
  'text' | 'text[]' | 'int' | 'int[]' | 'double precision' | 'timestamptz';

/**
 * Collects bound parameters for one statement, so independently built SQL
 * fragments can share a single, consistently numbered parameter list.
 */
export class SqlParameters {
  readonly values: unknown[] = [];

  bind(value: unknown, type: SqlParameterType): string {
    this.values.push(value);

    return `$${this.values.length}::${type}`;
  }
}

/**
 * A row in football_player_stats is written for every squad member, including
 * unused substitutes, so it is only counted as an appearance when there is
 * positive evidence that the player took part: minutes in either feed, or a
 * place in the starting line-up. A reported 0 minutes is not an appearance.
 */
export const APPEARANCE_PREDICATE = `(
    s.minutes_played > 0
    OR s.advanced_minutes_played > 0
    OR l.is_starter IS TRUE
)`;

/** Aggregated statistics for one player over the scoped appearances. */
export interface PlayerAggregate {
  playerId: string;
  appearances: number;
  starts: number;
  /** Appearances with a line-up entry, i.e. where `starts` is known. */
  matchesWithLineupData: number;
  minutesPlayed: MinutesTotal;
  advancedMinutesPlayed: MinutesTotal;
  additive: Record<AdditiveMetricKey, AdditiveStatistic>;
  averages: Record<AverageMetricKey, AverageStatistic>;
  weightedAverages: Record<WeightedAverageMetricKey, WeightedAverageStatistic>;
}

/** One club a player appeared for within the scope. */
export interface PlayerClubAggregate {
  playerId: string;
  clubId: string;
  name: string;
  imageUrl: string | null;
  appearances: number;
  starts: number;
  minutesPlayed: MinutesTotal;
}

/** One row per player with at least one appearance in scope. */
export function buildPlayerAggregateQuery(
  scope: PlayerAggregationScope,
): SqlQuery {
  const parameters = new SqlParameters();
  const cte = appearancesCte(scope, parameters);

  return {
    sql: `WITH ${cte}
${playerAggregateSelect()}
ORDER BY a.player_id`,
    parameters: parameters.values,
  };
}

/**
 * The SELECT that aggregates the `appearances` CTE into one row per player,
 * without ordering. Its columns are decoded by decodePlayerAggregateRow;
 * other queries may embed it as a CTE and filter or sort on its columns
 * (see aggregateAlias).
 */
export function playerAggregateSelect(): string {
  const columns = [
    `a.player_id AS "playerId"`,
    `COUNT(*)::int AS "appearances"`,
    `COUNT(*) FILTER (WHERE a.is_starter IS TRUE)::int AS "starts"`,
    `COUNT(a.is_starter)::int AS "matchesWithLineupData"`,
    ...minutesTotalColumns('minutes_played', 'minutesPlayed'),
    ...minutesTotalColumns('advanced_minutes_played', 'advancedMinutesPlayed'),
    ...entries(ADDITIVE_METRICS).flatMap(([key, source]) =>
      additiveColumns(key, minutesBasisOf(source)),
    ),
    ...entries(AVERAGE_METRICS).flatMap(([key, source]) =>
      averageColumns(key, minutesBasisOf(source)),
    ),
    ...entries(WEIGHTED_AVERAGE_METRICS).flatMap(([key, metric]) =>
      weightedAverageColumns(key, minutesBasisOf(metric.value)),
    ),
  ];

  return `SELECT
    ${columns.join(',\n    ')}
FROM appearances a
GROUP BY a.player_id`;
}

/** One row per player and club they appeared for, earliest club first. */
export function buildPlayerClubQuery(scope: AppearanceScope): SqlQuery {
  const parameters = new SqlParameters();
  const cte = appearancesCte(scope, parameters);

  return {
    sql: `WITH ${cte}
SELECT
    a.player_id AS "playerId",
    a.club_id AS "clubId",
    c.name AS "name",
    c.image_url AS "imageUrl",
    COUNT(*)::int AS "appearances",
    COUNT(*) FILTER (WHERE a.is_starter IS TRUE)::int AS "starts",
    ${minutesTotalColumns('minutes_played', 'minutesPlayed').join(',\n    ')}
FROM appearances a
JOIN football_clubs c ON c.club_id = a.club_id
GROUP BY a.player_id, a.club_id, c.name, c.image_url
ORDER BY a.player_id, MIN(a.kickoff_at), a.club_id`,
    parameters: parameters.values,
  };
}

// --- Decoding ----------------------------------------------------------------

type Row = Record<string, unknown>;

export function decodePlayerAggregateRow(row: Row): PlayerAggregate {
  return {
    playerId: String(row.playerId),
    appearances: int(row.appearances),
    starts: int(row.starts),
    matchesWithLineupData: int(row.matchesWithLineupData),
    minutesPlayed: decodeMinutesTotal(row, 'minutesPlayed'),
    advancedMinutesPlayed: decodeMinutesTotal(row, 'advancedMinutesPlayed'),
    additive: mapEntries(ADDITIVE_METRICS, (key, source) => ({
      total: nullableNumber(row[`${key}:total`]),
      per90: nullableNumber(row[`${key}:per90`]),
      coverage: decodeCoverage(row, key, minutesBasisOf(source)),
    })),
    averages: mapEntries(AVERAGE_METRICS, (key, source) => ({
      value: nullableNumber(row[`${key}:value`]),
      coverage: decodeCoverage(row, key, minutesBasisOf(source)),
    })),
    weightedAverages: mapEntries(WEIGHTED_AVERAGE_METRICS, (key, metric) => ({
      value: nullableNumber(row[`${key}:value`]),
      weightTotal: nullableNumber(row[`${key}:weight`]),
      coverage: decodeCoverage(row, key, minutesBasisOf(metric.value)),
    })),
  };
}

export function decodePlayerClubRow(row: Row): PlayerClubAggregate {
  return {
    playerId: String(row.playerId),
    clubId: String(row.clubId),
    name: String(row.name),
    imageUrl: row.imageUrl == null ? null : String(row.imageUrl),
    appearances: int(row.appearances),
    starts: int(row.starts),
    minutesPlayed: decodeMinutesTotal(row, 'minutesPlayed'),
  };
}

/**
 * The aggregate for a player with no appearances in scope: zero appearances
 * and minutes (they genuinely did not play), and every metric null with zero
 * coverage (nothing was observed).
 */
export function emptyPlayerAggregate(playerId: string): PlayerAggregate {
  const coverage = (minutesBasis: MinutesBasis) => ({
    matchesWithData: 0,
    matchesWithMinutes: 0,
    minutesWithData: 0,
    minutesBasis,
  });

  return {
    playerId,
    appearances: 0,
    starts: 0,
    matchesWithLineupData: 0,
    minutesPlayed: { total: 0, matchesWithData: 0 },
    advancedMinutesPlayed: { total: 0, matchesWithData: 0 },
    additive: mapEntries(ADDITIVE_METRICS, (_key, source) => ({
      total: null,
      per90: null,
      coverage: coverage(minutesBasisOf(source)),
    })),
    averages: mapEntries(AVERAGE_METRICS, (_key, source) => ({
      value: null,
      coverage: coverage(minutesBasisOf(source)),
    })),
    weightedAverages: mapEntries(WEIGHTED_AVERAGE_METRICS, (_key, metric) => ({
      value: null,
      weightTotal: null,
      coverage: coverage(minutesBasisOf(metric.value)),
    })),
  };
}

// --- SQL fragments -----------------------------------------------------------

/**
 * The FROM and WHERE clauses selecting a scope's appearances: one row per
 * (match, player) with player statistics, aliased `s` (football_player_stats),
 * `m` (football_matches) and `l` (football_lineups, possibly absent). Shared
 * by every query that needs "the player's appearances", so they all agree on
 * what an appearance is.
 */
export function appearanceSource(
  scope: AppearanceScope,
  parameters: SqlParameters,
): string {
  const conditions = [`m.season = ${parameters.bind(scope.season, 'text')}`];

  if ('leagueIds' in scope) {
    if (scope.leagueIds !== null) {
      conditions.push(
        `m.league_id = ANY(${parameters.bind([...scope.leagueIds], 'text[]')})`,
      );
    }
  } else if (scope.leagueId !== null) {
    conditions.push(`m.league_id = ${parameters.bind(scope.leagueId, 'text')}`);
  }

  if (scope.clubId !== null) {
    conditions.push(`s.club_id = ${parameters.bind(scope.clubId, 'text')}`);
  }

  if (scope.playerIds !== null) {
    conditions.push(
      `s.player_id = ANY(${parameters.bind([...scope.playerIds], 'text[]')})`,
    );
  }

  conditions.push(APPEARANCE_PREDICATE);

  return `FROM football_player_stats s
    JOIN football_matches m ON m.match_id = s.match_id
    LEFT JOIN football_lineups l
        ON l.match_id = s.match_id AND l.player_id = s.player_id
    WHERE ${conditions.join('\n        AND ')}`;
}

/**
 * `appearances AS (...)`, without the WITH keyword: one row per (match,
 * player) appearance in scope, with every catalogued metric extracted into
 * its own column (named after the metric key, or `<key>:value` /
 * `<key>:weight` for weighted averages).
 */
export function appearancesCte(
  scope: AppearanceScope,
  parameters: SqlParameters,
): string {
  const metricColumns = [
    ...entries(ADDITIVE_METRICS).map(
      ([key, source]) => `${extract(source)} AS ${quote(key)}`,
    ),
    ...entries(AVERAGE_METRICS).map(
      ([key, source]) => `${extract(source)} AS ${quote(key)}`,
    ),
    ...entries(WEIGHTED_AVERAGE_METRICS).flatMap(([key, metric]) => [
      `${extract(metric.value)} AS ${quote(`${key}:value`)}`,
      `${extract(metric.weight)} AS ${quote(`${key}:weight`)}`,
    ]),
  ];

  return `appearances AS (
    SELECT
        s.match_id,
        s.player_id,
        s.club_id,
        m.league_id,
        m.kickoff_at,
        l.is_starter,
        l.position_id,
        s.minutes_played,
        s.advanced_minutes_played,
        ${metricColumns.join(',\n        ')}
    ${appearanceSource(scope, parameters)}
)`;
}

/**
 * The SQL expression for a metric's value in one match, as double precision.
 * A missing JSON key, a JSON null and any non-numeric JSON value all give
 * NULL ("not reported"); a reported 0 stays 0.
 */
function extract(source: MetricSource): string {
  if (source.kind === 'standard') {
    return `s.${identifier(source.column)}::double precision`;
  }

  const path = `s.advanced_stats -> '${identifier(source.group)}' -> '${identifier(source.field)}'`;

  return `CASE WHEN jsonb_typeof(${path}) = 'number'
            THEN (${path})::text::double precision END`;
}

/** `<alias>:total` and `<alias>:matches` over the `appearances` CTE `a`. */
export function minutesTotalColumns(
  column: MinutesBasis,
  alias: string,
): string[] {
  return [
    `SUM(a.${column})::int AS ${quote(`${alias}:total`)}`,
    `COUNT(a.${column})::int AS ${quote(`${alias}:matches`)}`,
  ];
}

/**
 * Appearances in which the metric was `reported` and its minutes basis is
 * positive. Only these are eligible for per-90: an appearance with missing or
 * zero minutes cannot carry its values into a rate whose denominator it adds
 * nothing to.
 */
function withMinutes(basis: MinutesBasis, reported: string): string {
  return `${reported} AND a.${basis} > 0`;
}

/** Coverage columns: `:matches` reported, `:eligible` and `:minutes` with minutes. */
function coverageColumns(
  key: string,
  basis: MinutesBasis,
  reported: string,
): string[] {
  const eligible = withMinutes(basis, reported);

  return [
    `COUNT(*) FILTER (WHERE ${reported})::int AS ${quote(`${key}:matches`)}`,
    `COUNT(*) FILTER (WHERE ${eligible})::int AS ${quote(`${key}:eligible`)}`,
    `COALESCE(SUM(a.${basis}) FILTER (WHERE ${eligible}), 0)::int AS ${quote(`${key}:minutes`)}`,
  ];
}

function additiveColumns(key: string, basis: MinutesBasis): string[] {
  const value = `a.${quote(key)}`;
  const reported = `${value} IS NOT NULL`;
  const eligible = withMinutes(basis, reported);

  return [
    // The total uses every reporting appearance.
    `SUM(${value})::double precision AS ${quote(`${key}:total`)}`,
    ...coverageColumns(key, basis, reported),
    // Numerator and denominator are filtered by one and the same
    // predicate, so they always cover exactly the same appearances.
    `(SUM(${value}) FILTER (WHERE ${eligible}) * 90.0
            / NULLIF(SUM(a.${basis}) FILTER (WHERE ${eligible}), 0)
        )::double precision AS ${quote(`${key}:per90`)}`,
  ];
}

function averageColumns(key: string, basis: MinutesBasis): string[] {
  const value = `a.${quote(key)}`;

  return [
    `AVG(${value})::double precision AS ${quote(`${key}:value`)}`,
    ...coverageColumns(key, basis, `${value} IS NOT NULL`),
  ];
}

function weightedAverageColumns(key: string, basis: MinutesBasis): string[] {
  const value = `a.${quote(`${key}:value`)}`;
  const weight = `a.${quote(`${key}:weight`)}`;
  const both = `${value} IS NOT NULL AND ${weight} IS NOT NULL`;

  return [
    `(SUM(${value} * ${weight}) FILTER (WHERE ${both})
            / NULLIF(SUM(${weight}) FILTER (WHERE ${both}), 0)
        )::double precision AS ${quote(`${key}:value`)}`,
    `SUM(${weight}) FILTER (WHERE ${both})::double precision AS ${quote(`${key}:weight`)}`,
    ...coverageColumns(key, basis, both),
  ];
}

// --- Helpers -----------------------------------------------------------------

function decodeCoverage(row: Row, key: string, minutesBasis: MinutesBasis) {
  return {
    matchesWithData: int(row[`${key}:matches`]),
    matchesWithMinutes: int(row[`${key}:eligible`]),
    minutesWithData: int(row[`${key}:minutes`]),
    minutesBasis,
  };
}

export function decodeMinutesTotal(row: Row, alias: string): MinutesTotal {
  return {
    total: nullableNumber(row[`${alias}:total`]),
    matchesWithData: int(row[`${alias}:matches`]),
  };
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    throw new TypeError(`Expected a finite number, received ${value}`);
  }

  return parsed;
}

function int(value: unknown): number {
  const parsed = nullableNumber(value);

  if (parsed === null || !Number.isInteger(parsed)) {
    throw new TypeError(`Expected an integer, received ${value}`);
  }

  return parsed;
}

/** Catalogue names only; rejects anything that is not a plain identifier. */
function identifier(name: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier "${name}"`);
  }

  return name;
}

/**
 * The column alias under which playerAggregateSelect returns one part of an
 * aggregated value: `total`, `per90`, `value`, `weight`, or the coverage
 * counts `matches`, `eligible` and `minutes`.
 */
export type AggregatePart =
  'total' | 'per90' | 'value' | 'weight' | 'matches' | 'eligible' | 'minutes';

export function aggregateAlias(key: string, part: AggregatePart): string {
  return `${key}:${part}`;
}

/** Quotes a catalogue alias; rejects anything that is not a plain name. */
export function quote(alias: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_:]*$/.test(alias)) {
    throw new Error(`Unsafe SQL alias "${alias}"`);
  }

  return `"${alias}"`;
}

function entries<T extends object>(
  record: T,
): [keyof T & string, T[keyof T]][] {
  return Object.entries(record) as [keyof T & string, T[keyof T]][];
}

function mapEntries<T extends object, R>(
  record: T,
  map: (key: keyof T & string, value: T[keyof T]) => R,
): Record<keyof T, R> {
  return Object.fromEntries(
    entries(record).map(([key, value]) => [key, map(key, value)]),
  ) as Record<keyof T, R>;
}
