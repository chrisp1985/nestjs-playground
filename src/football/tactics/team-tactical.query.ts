import type { SqlQuery } from '../statistics/player-aggregation.query.js';
import {
  sourcePath,
  TEAM_TACTICAL_METRICS,
  type TeamMetricCoverage,
  type TeamMetricDefinition,
  type TeamStatSource,
  type TeamTacticalMetrics,
} from './team-tactical-metrics.js';

/*
 * Builds the PostgreSQL for a club's tactical profile and decodes its rows.
 * Pure: no database access. Every caller-supplied value is a bound parameter;
 * the only text spliced into SQL comes from the metric catalogue and is
 * checked to be a plain identifier.
 *
 * Both queries start from `club_matches`: the ingested matches in scope in
 * which the club played. football_team_stats is joined on its full primary
 * key (match_id, club_id) with the club bound, so each match contributes at
 * most one team statistics row, and never the opponent's.
 */

export interface TeamTacticalSqlScope {
  clubId: string;
  season: string;
  leagueId: string | null;
}

/** One ingested match in scope in which the club played. */
export interface TeamMatchRow {
  matchId: string;
  leagueId: string;
  kickoffAt: Date;
  status: string;
  isHome: boolean;
  /** Null when the provider reported no score for the club. */
  goalsFor: number | null;
  goalsAgainst: number | null;
  hasTeamStatistics: boolean;
  formation: string | null;
  /** advanced_stats is present and is a JSON object. */
  hasAdvancedStatistics: boolean;
}

/**
 * `club_matches`, binding the club as $1, the season as $2 and, when set, the
 * league as $3.
 */
function clubMatchesCte(scope: TeamTacticalSqlScope): {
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
    SELECT
        m.match_id,
        m.league_id,
        m.kickoff_at,
        m.status,
        m.home_club_id = $1::text AS is_home,
        CASE WHEN m.home_club_id = $1::text
            THEN m.home_score ELSE m.away_score END AS goals_for,
        CASE WHEN m.home_club_id = $1::text
            THEN m.away_score ELSE m.home_score END AS goals_against
    FROM football_matches m
    WHERE ${conditions.join('\n        AND ')}
)`,
    parameters,
  };
}

export function buildTeamMatchesQuery(scope: TeamTacticalSqlScope): SqlQuery {
  const { cte, parameters } = clubMatchesCte(scope);

  return {
    sql: `${cte}
SELECT
    cm.match_id AS "matchId",
    cm.league_id AS "leagueId",
    cm.kickoff_at AS "kickoffAt",
    cm.status AS "status",
    cm.is_home AS "isHome",
    cm.goals_for AS "goalsFor",
    cm.goals_against AS "goalsAgainst",
    t.match_id IS NOT NULL AS "hasTeamStatistics",
    t.formation AS "formation",
    COALESCE(jsonb_typeof(t.advanced_stats) = 'object', FALSE)
        AS "hasAdvancedStatistics"
FROM club_matches cm
LEFT JOIN football_team_stats t
    ON t.match_id = cm.match_id AND t.club_id = $1::text
ORDER BY cm.kickoff_at, cm.match_id`,
    parameters,
  };
}

/**
 * One row aggregating every catalogued metric over the club's matches with
 * advanced statistics. Without GROUP BY it always returns exactly one row:
 * with no matches every value is null and every count zero.
 */
export function buildTeamMetricsQuery(scope: TeamTacticalSqlScope): SqlQuery {
  const { cte, parameters } = clubMatchesCte(scope);
  const sources = new Map<string, TeamStatSource>();

  for (const [, , definition] of metricEntries()) {
    for (const source of inputsOf(definition)) {
      sources.set(sourcePath(source), source);
    }
  }

  const extracted = [...sources].map(
    ([path, source]) => `${extract(source)} AS ${quote(path)}`,
  );
  const columns = metricEntries().flatMap(([category, key, definition]) =>
    aggregateColumns(`${category}.${key}`, definition),
  );

  return {
    sql: `${cte},
team AS (
    SELECT
        ${extracted.join(',\n        ')}
    FROM club_matches cm
    JOIN football_team_stats t
        ON t.match_id = cm.match_id AND t.club_id = $1::text
    WHERE jsonb_typeof(t.advanced_stats) = 'object'
)
SELECT
    ${columns.join(',\n    ')}
FROM team`,
    parameters,
  };
}

// --- SQL fragments -----------------------------------------------------------

/**
 * The SQL expression for a field's value in one match, as double precision.
 * A missing JSON key, a JSON null and any non-numeric JSON value all give
 * NULL ("not reported"); a reported 0 stays 0.
 */
function extract(source: TeamStatSource): string {
  const path = `t.advanced_stats -> '${identifier(source.group)}' -> '${identifier(source.field)}'`;

  return `CASE WHEN jsonb_typeof(${path}) = 'number'
            THEN (${path})::text::double precision END`;
}

function column(source: TeamStatSource): string {
  return quote(sourcePath(source));
}

function aggregateColumns(
  alias: string,
  definition: TeamMetricDefinition,
): string[] {
  const value = column(definition.source);

  switch (definition.method) {
    case 'sum':
      return [
        `SUM(${value}) AS ${quote(`${alias}:total`)}`,
        // AVG ignores NULLs: the total divided by the reporting matches only.
        `AVG(${value}) AS ${quote(`${alias}:perMatch`)}`,
        `COUNT(${value})::int AS ${quote(`${alias}:matches`)}`,
      ];
    case 'mean_of_match_values':
      return [
        `AVG(${value}) AS ${quote(`${alias}:value`)}`,
        `COUNT(${value})::int AS ${quote(`${alias}:matches`)}`,
      ];
    case 'weighted_mean': {
      const weight = column(definition.weight);
      const both = `${value} IS NOT NULL AND ${weight} IS NOT NULL`;

      return [
        `(SUM(${value} * ${weight}) FILTER (WHERE ${both})
            / NULLIF(SUM(${weight}) FILTER (WHERE ${both}), 0)
        ) AS ${quote(`${alias}:value`)}`,
        `SUM(${weight}) FILTER (WHERE ${both}) AS ${quote(`${alias}:weight`)}`,
        `COUNT(*) FILTER (WHERE ${both})::int AS ${quote(`${alias}:matches`)}`,
      ];
    }
    case 'pooled_ratio': {
      const numerator = column(definition.numerator);
      const denominator = column(definition.denominator);
      const both = `${numerator} IS NOT NULL AND ${denominator} IS NOT NULL`;

      return [
        `(SUM(${numerator}) FILTER (WHERE ${both})
            / NULLIF(SUM(${denominator}) FILTER (WHERE ${both}), 0)
        ) AS ${quote(`${alias}:value`)}`,
        `SUM(${numerator}) FILTER (WHERE ${both}) AS ${quote(`${alias}:numerator`)}`,
        `SUM(${denominator}) FILTER (WHERE ${both}) AS ${quote(`${alias}:denominator`)}`,
        `COUNT(*) FILTER (WHERE ${both})::int AS ${quote(`${alias}:matches`)}`,
        `AVG(${value}) AS ${quote(`${alias}:meanValue`)}`,
        `COUNT(${value})::int AS ${quote(`${alias}:meanMatches`)}`,
      ];
    }
  }
}

// --- Decoding ----------------------------------------------------------------

type Row = Record<string, unknown>;

export function decodeTeamMatchRow(row: Row): TeamMatchRow {
  return {
    matchId: text(row.matchId),
    leagueId: text(row.leagueId),
    kickoffAt: date(row.kickoffAt),
    status: text(row.status),
    isHome: bool(row.isHome),
    goalsFor: row.goalsFor == null ? null : int(row.goalsFor),
    goalsAgainst: row.goalsAgainst == null ? null : int(row.goalsAgainst),
    hasTeamStatistics: bool(row.hasTeamStatistics),
    formation: row.formation == null ? null : text(row.formation),
    hasAdvancedStatistics: bool(row.hasAdvancedStatistics),
  };
}

/** Match counts the per-metric coverage is expressed against. */
export interface TeamMatchCounts {
  clubMatches: number;
  matchesWithAdvancedStatistics: number;
}

/** Decodes the single row of buildTeamMetricsQuery. */
export function decodeTeamMetricsRow(
  row: Row,
  counts: TeamMatchCounts,
): TeamTacticalMetrics {
  const coverage = (matchesWithData: number): TeamMetricCoverage => {
    if (matchesWithData > counts.matchesWithAdvancedStatistics) {
      throw new Error(
        `A metric reports ${matchesWithData} matches but only ${counts.matchesWithAdvancedStatistics} have advanced statistics`,
      );
    }

    return {
      matchesWithData,
      matchesMissingMetric:
        counts.matchesWithAdvancedStatistics - matchesWithData,
      matchesWithoutAdvancedStatistics:
        counts.clubMatches - counts.matchesWithAdvancedStatistics,
    };
  };

  const metrics: Record<string, Record<string, unknown>> = {};

  for (const [category, key, definition] of metricEntries()) {
    const alias = `${category}.${key}`;
    const get = (suffix: string) => row[`${alias}:${suffix}`];
    const source = sourcePath(definition.source);
    let statistic: unknown;

    switch (definition.method) {
      case 'sum':
        statistic = {
          method: 'sum',
          source,
          total: nullableNumber(get('total')),
          perMatch: nullableNumber(get('perMatch')),
          coverage: coverage(int(get('matches'))),
        };
        break;
      case 'mean_of_match_values':
        statistic = {
          method: 'mean_of_match_values',
          source,
          value: nullableNumber(get('value')),
          coverage: coverage(int(get('matches'))),
        };
        break;
      case 'weighted_mean':
        statistic = {
          method: 'weighted_mean',
          source,
          weightSource: sourcePath(definition.weight),
          value: nullableNumber(get('value')),
          weightTotal: nullableNumber(get('weight')),
          coverage: coverage(int(get('matches'))),
        };
        break;
      case 'pooled_ratio':
        statistic = {
          method: 'pooled_ratio',
          source,
          numeratorSource: sourcePath(definition.numerator),
          denominatorSource: sourcePath(definition.denominator),
          value: nullableNumber(get('value')),
          numeratorTotal: nullableNumber(get('numerator')),
          denominatorTotal: nullableNumber(get('denominator')),
          coverage: coverage(int(get('matches'))),
          meanOfMatchValues: {
            method: 'mean_of_match_values',
            value: nullableNumber(get('meanValue')),
            coverage: coverage(int(get('meanMatches'))),
          },
        };
        break;
    }

    (metrics[category] ??= {})[key] = statistic;
  }

  return metrics as unknown as TeamTacticalMetrics;
}

// --- Helpers -----------------------------------------------------------------

function metricEntries(): [string, string, TeamMetricDefinition][] {
  return Object.entries(TEAM_TACTICAL_METRICS).flatMap(([category, metrics]) =>
    Object.entries(metrics as Record<string, TeamMetricDefinition>).map(
      ([key, definition]): [string, string, TeamMetricDefinition] => [
        category,
        key,
        definition,
      ],
    ),
  );
}

function inputsOf(definition: TeamMetricDefinition): TeamStatSource[] {
  switch (definition.method) {
    case 'weighted_mean':
      return [definition.source, definition.weight];
    case 'pooled_ratio':
      return [definition.source, definition.numerator, definition.denominator];
    default:
      return [definition.source];
  }
}

/** Catalogue names only; rejects anything that is not a plain identifier. */
function identifier(name: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier "${name}"`);
  }

  return name;
}

function quote(alias: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_.:]*$/.test(alias)) {
    throw new Error(`Unsafe SQL alias "${alias}"`);
  }

  return `"${alias}"`;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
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

function text(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError(`Expected a string, received ${String(value)}`);
  }

  return value;
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`Expected a boolean, received ${String(value)}`);
  }

  return value;
}

function date(value: unknown): Date {
  const parsed = value instanceof Date ? value : new Date(String(value));

  if (Number.isNaN(parsed.getTime())) {
    throw new TypeError(`Expected a timestamp, received ${String(value)}`);
  }

  return parsed;
}
