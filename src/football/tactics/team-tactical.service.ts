import { Injectable } from '@nestjs/common';
import { FINISHED_MATCH_STATUS } from '../mapping/football-data.mapper.js';
import {
  AGGREGATION_METHOD_DESCRIPTIONS,
  type TeamMetricCoverage,
  type TeamTacticalMetrics,
} from './team-tactical-metrics.js';
import type {
  PartialMetricCoverage,
  TeamFormations,
  TeamMatchSummary,
  TeamResults,
  TeamResultSummary,
  TeamTacticalCoverage,
  TeamTacticalLimitation,
  TeamTacticalProfile,
  TeamTacticalQuery,
  TeamTacticalScope,
} from './team-tactical.dto.js';
import type { TeamMatchRow } from './team-tactical.query.js';
import {
  TeamTacticalRepository,
  type TeamTacticalEvidence,
} from './team-tactical.repository.js';

/** Raised before any database work for a malformed query. */
export class InvalidTeamTacticalQueryError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid team tactical query: ${reason}`);
    this.name = 'InvalidTeamTacticalQueryError';
  }
}

/**
 * An evidence-based description of how a club has played in its ingested
 * matches: results, formations and aggregated advanced team metrics, each
 * with the method used and the matches it is based on. Reads only locally
 * ingested data, and reports evidence without judging it: no style labels or
 * recruitment needs are inferred.
 */
@Injectable()
export class TeamTacticalService {
  constructor(private readonly repository: TeamTacticalRepository) {}

  /** Null when the club id is unknown. */
  async analyseTeamTactics(
    query: TeamTacticalQuery,
  ): Promise<TeamTacticalProfile | null> {
    const { clubId, scope } = normaliseQuery(query);
    const evidence = await this.repository.loadEvidence({ clubId, ...scope });

    return evidence ? buildTeamTacticalProfile(scope, evidence) : null;
  }
}

/** Assembles the profile from the loaded evidence. Pure. */
export function buildTeamTacticalProfile(
  scope: TeamTacticalScope,
  { club, matches, metrics }: TeamTacticalEvidence,
): TeamTacticalProfile {
  const coverage = buildCoverage(matches, metrics);

  return {
    club: { clubId: club.clubId, name: club.name, imageUrl: club.imageUrl },
    scope,
    matches: buildMatchSummary(matches),
    results: buildResults(matches),
    formations: buildFormations(matches),
    metrics,
    aggregationMethods: AGGREGATION_METHOD_DESCRIPTIONS,
    coverage,
    limitations: buildLimitations(coverage),
  };
}

// --- Matches and results -----------------------------------------------------

function buildMatchSummary(matches: TeamMatchRow[]): TeamMatchSummary {
  const kickoffs = matches.map((match) => match.kickoffAt.getTime());

  return {
    ingested: matches.length,
    earliestKickoffAt: kickoffs.length ? new Date(Math.min(...kickoffs)) : null,
    latestKickoffAt: kickoffs.length ? new Date(Math.max(...kickoffs)) : null,
    leagueIds: [...new Set(matches.map((match) => match.leagueId))].sort(),
  };
}

/** A finished match with both scores reported. */
export function hasResult(match: TeamMatchRow): match is TeamMatchRow & {
  goalsFor: number;
  goalsAgainst: number;
} {
  return (
    match.status === FINISHED_MATCH_STATUS &&
    match.goalsFor !== null &&
    match.goalsAgainst !== null
  );
}

function buildResults(matches: TeamMatchRow[]): TeamResults {
  return {
    overall: summariseResults(matches),
    home: summariseResults(matches.filter((match) => match.isHome)),
    away: summariseResults(matches.filter((match) => !match.isHome)),
  };
}

function summariseResults(matches: TeamMatchRow[]): TeamResultSummary {
  const decided = matches.filter(hasResult);
  const count = (predicate: (goalsFor: number, against: number) => boolean) =>
    decided.filter((match) => predicate(match.goalsFor, match.goalsAgainst))
      .length;
  const goalsScored = decided.reduce((sum, match) => sum + match.goalsFor, 0);
  const goalsConceded = decided.reduce(
    (sum, match) => sum + match.goalsAgainst,
    0,
  );
  const perMatch = (goals: number) =>
    decided.length ? goals / decided.length : null;

  return {
    matches: matches.length,
    matchesWithResult: decided.length,
    wins: count((scored, conceded) => scored > conceded),
    draws: count((scored, conceded) => scored === conceded),
    losses: count((scored, conceded) => scored < conceded),
    goalsScored,
    goalsConceded,
    goalDifference: goalsScored - goalsConceded,
    goalsScoredPerMatch: perMatch(goalsScored),
    goalsConcededPerMatch: perMatch(goalsConceded),
  };
}

function buildFormations(matches: TeamMatchRow[]): TeamFormations {
  const counts = new Map<string, number>();

  for (const { formation } of matches) {
    if (formation !== null) {
      counts.set(formation, (counts.get(formation) ?? 0) + 1);
    }
  }

  const matchesWithFormation = [...counts.values()].reduce((a, b) => a + b, 0);

  return {
    matchesWithFormation,
    matchesWithoutFormation: matches.length - matchesWithFormation,
    frequencies: [...counts]
      .map(([formation, count]) => ({
        formation,
        matches: count,
        proportion: count / matchesWithFormation,
      }))
      .sort(
        (a, b) =>
          b.matches - a.matches || a.formation.localeCompare(b.formation),
      ),
  };
}

// --- Coverage and limitations ------------------------------------------------

function buildCoverage(
  matches: TeamMatchRow[],
  metrics: TeamTacticalMetrics,
): TeamTacticalCoverage {
  const matchesWithAdvancedStatistics = matches.filter(
    (match) => match.hasAdvancedStatistics,
  ).length;

  return {
    ingestedMatches: matches.length,
    matchesWithResult: matches.filter(hasResult).length,
    matchesWithTeamStatistics: matches.filter((m) => m.hasTeamStatistics)
      .length,
    matchesWithFormation: matches.filter((m) => m.formation !== null).length,
    matchesWithAdvancedStatistics,
    partialMetrics: findPartialMetrics(metrics, matchesWithAdvancedStatistics),
  };
}

function findPartialMetrics(
  metrics: TeamTacticalMetrics,
  matchesWithAdvancedStatistics: number,
): PartialMetricCoverage[] {
  return Object.entries(metrics).flatMap(([category, group]) =>
    Object.entries(group as Record<string, { coverage: TeamMetricCoverage }>)
      .filter(([, metric]) => metric.coverage.matchesMissingMetric > 0)
      .map(([key, metric]) => ({
        metric: `${category}.${key}`,
        matchesWithData: metric.coverage.matchesWithData,
        matchesWithAdvancedStatistics,
      })),
  );
}

export const STANDING_LIMITATIONS: readonly TeamTacticalLimitation[] = [
  {
    code: 'ingested_matches_not_full_season',
    message:
      'The profile covers only the matches ingested locally, which need not be the whole season or every competition the club played in.',
  },
  {
    code: 'no_tactical_labels',
    message:
      'Metrics are reported as evidence only: no playing-style label, tactical identity or recruitment need is inferred from them.',
  },
  {
    code: 'provider_metric_definitions',
    message:
      'Advanced metrics use the data provider’s definitions (for example of a defensive action, sequence or box entry), which may differ from other sources.',
  },
  {
    code: 'match_level_averages_not_season_ratios',
    message:
      'Shares, positions, durations and rates whose numerator and denominator are not reported (possession, field tilt, average action positions, ball recovery time, direct speed, passes per sequence, sequence time) are plain means of the match values, not season-level ratios.',
  },
];

function buildLimitations(
  coverage: TeamTacticalCoverage,
): TeamTacticalLimitation[] {
  const limitations = [...STANDING_LIMITATIONS];
  const total = coverage.ingestedMatches;

  if (total === 0) {
    limitations.push({
      code: 'no_ingested_matches',
      message:
        'No ingested matches involve the club in this scope, so no results, formations or tactical metrics have been observed.',
    });

    return limitations;
  }

  const withoutAdvanced = total - coverage.matchesWithAdvancedStatistics;

  if (withoutAdvanced > 0) {
    limitations.push({
      code: 'matches_without_advanced_statistics',
      message: `${withoutAdvanced} of ${total} ingested matches have no advanced statistics for the club; tactical metrics are based on the other ${coverage.matchesWithAdvancedStatistics}.`,
    });
  }

  const withoutResult = total - coverage.matchesWithResult;

  if (withoutResult > 0) {
    limitations.push({
      code: 'matches_without_result',
      message: `${withoutResult} of ${total} ingested matches are not finished or lack a complete score; they are excluded from results and goals.`,
    });
  }

  const withoutFormation = total - coverage.matchesWithFormation;

  if (withoutFormation > 0) {
    limitations.push({
      code: 'matches_without_formation',
      message: `${withoutFormation} of ${total} ingested matches have no formation reported for the club; formation proportions are of the other ${coverage.matchesWithFormation}.`,
    });
  }

  if (coverage.partialMetrics.length > 0) {
    limitations.push({
      code: 'partial_metric_coverage',
      message: `${coverage.partialMetrics.length} metrics are missing from some matches with advanced statistics (${coverage.partialMetrics
        .map(
          (metric) =>
            `${metric.metric}: ${metric.matchesWithData} of ${metric.matchesWithAdvancedStatistics}`,
        )
        .join(
          ', ',
        )}); their totals and averages cover only the matches that report them.`,
    });
  }

  return limitations;
}

// --- Query validation --------------------------------------------------------

function normaliseQuery(query: TeamTacticalQuery): {
  clubId: string;
  scope: TeamTacticalScope;
} {
  return {
    clubId: requireText(query.clubId, 'clubId'),
    scope: {
      season: requireText(query.season, 'season'),
      leagueId:
        query.leagueId === undefined || query.leagueId === null
          ? null
          : requireText(query.leagueId, 'leagueId'),
    },
  };
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidTeamTacticalQueryError(
      `${field} must be a non-empty string`,
    );
  }

  return value;
}
