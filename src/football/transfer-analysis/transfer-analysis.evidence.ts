import {
  footballEvidence,
  type FootballToolEvidence,
} from '../../agent/tools/football/football-tool-evidence.js';
import { FOOTBALL_TOOL_NAMES } from '../../agent/tools/football/football-tool-names.js';
import type {
  AgentRunResult,
  AgentToolExecution,
  AgentToolFailure,
} from '../../agent/types/agent-run.type.js';
import type { SquadAnalysis } from '../squad/squad-analysis.dto.js';
import type { PlayerStatistics } from '../statistics/player-statistics.dto.js';
import type { TeamTacticalProfile } from '../tactics/team-tactical.dto.js';
import type { TeamMetricCoverage } from '../tactics/team-tactical-metrics.js';
import { readPerformanceStatistic } from './performance-statistics.js';
import type { EvidenceReference } from './transfer-analysis-draft.dto.js';
import type {
  AnalysisEvidence,
  PlayerMetricEvidence,
  TransferAnalysisCriteria,
} from './transfer-analysis.dto.js';
import { TransferAnalysisFailedError } from './transfer-analysis.errors.js';

/*
 * Verification of a draft against the private evidence of the agent run that
 * produced it. Pure: reads only what the run's successful tool calls
 * returned, and never queries anything.
 *
 * Evidence counts only when its scope is the request's. Calls with any other
 * scope are ignored, whatever else they returned.
 */

export type AgentRunEvidence = Pick<
  AgentRunResult,
  'successfulTools' | 'failedTools'
>;

const TOOLS = FOOTBALL_TOOL_NAMES;

// --- Club evidence -----------------------------------------------------------

/**
 * - available: both analyses of the requested scope, with ingested matches.
 * - no_matches: the club is known, but has no ingested match in scope.
 * - unknown_club: the club is not in the ingested data.
 */
export type ClubEvidence =
  | {
      status: 'available';
      tactical: TeamTacticalProfile;
      squad: SquadAnalysis;
      /** Squad players' statistics for this club and scope, by player id. */
      playerStatistics: ReadonlyMap<string, PlayerStatistics>;
    }
  | { status: 'no_matches' | 'unknown_club' };

export type AvailableClubEvidence = Extract<
  ClubEvidence,
  { status: 'available' }
>;

export function collectClubEvidence(
  criteria: TransferAnalysisCriteria,
  run: AgentRunEvidence,
): ClubEvidence {
  const inScope = (item: {
    club: { clubId: string };
    scope: { season: string; leagueId: string | null };
  }) =>
    item.club.clubId === criteria.clubId &&
    item.scope.season === criteria.season &&
    item.scope.leagueId === criteria.leagueId;
  const tactical = agreed(
    evidenceOf(run, TOOLS.teamTacticalProfile).filter(inScope),
    'the tactical profile',
  );
  const squad = agreed(
    evidenceOf(run, TOOLS.squadAnalysis).filter(inScope),
    'the squad analysis',
  );
  const counts = [
    tactical?.coverage.ingestedMatches,
    squad?.coverage.clubMatches,
  ].filter((count) => count !== undefined);

  if (new Set(counts).size > 1) {
    throw new TransferAnalysisFailedError('inconsistent_evidence', [
      `the tactical profile covers ${counts[0]} matches but the squad analysis ${counts[1]}`,
    ]);
  }

  // Either tool is enough to establish that there is nothing to analyse.
  if (counts[0] === 0) {
    return { status: 'no_matches' };
  }

  if (counts.length === 0 && isUnknownClub(criteria, run)) {
    return { status: 'unknown_club' };
  }

  if (!tactical || !squad) {
    const missing = tactical ? TOOLS.squadAnalysis : TOOLS.teamTacticalProfile;

    throw unexpectedFailures(run).some((item) => item.toolName === missing)
      ? new TransferAnalysisFailedError('tool_failure', [`${missing} failed`])
      : new TransferAnalysisFailedError('unverifiable_output', [
          `${missing} was not retrieved for the requested club, season and league scope`,
        ]);
  }

  return {
    status: 'available',
    tactical,
    squad,
    playerStatistics: collectPlayerStatistics(criteria, run),
  };
}

function collectPlayerStatistics(
  criteria: TransferAnalysisCriteria,
  run: AgentRunEvidence,
): ReadonlyMap<string, PlayerStatistics> {
  const inScope = evidenceOf(run, TOOLS.playerStatistics).filter(
    ({ scope }) =>
      scope.clubId === criteria.clubId &&
      scope.season === criteria.season &&
      scope.leagueId === criteria.leagueId,
  );
  const playerIds = new Set(inScope.map((item) => item.playerId));

  return new Map(
    [...playerIds].map((playerId) => [
      playerId,
      agreed(
        inScope.filter((item) => item.playerId === playerId),
        `the statistics of player ${playerId}`,
      )!,
    ]),
  );
}

function isUnknownClub(
  criteria: TransferAnalysisCriteria,
  run: AgentRunEvidence,
): boolean {
  return (run.failedTools ?? []).some(
    ({ toolName, code, input }) =>
      code === 'not_found' &&
      (toolName === TOOLS.teamTacticalProfile ||
        toolName === TOOLS.squadAnalysis) &&
      (input as { clubId?: unknown } | null)?.clubId === criteria.clubId,
  );
}

// --- Evidence references -----------------------------------------------------

/**
 * Resolves the references behind one claim to evidence with the original
 * values. Every reference must resolve, and at least one must have a reported
 * value: a claim cannot rest on missing data alone. Problems go to `issues`.
 */
export function resolveReferences(
  references: readonly EvidenceReference[],
  field: string,
  club: AvailableClubEvidence,
  issues: string[],
): AnalysisEvidence[] {
  const resolved = references.map((reference, index) => {
    const evidence = resolveReference(reference, club);

    if (typeof evidence === 'string') {
      issues.push(`${field}[${index}]: ${evidence}`);
      return null;
    }

    return evidence;
  });
  const evidence = resolved.filter((item) => item !== null);

  if (
    evidence.length === references.length &&
    !evidence.some((item) => isReported(item, club))
  ) {
    issues.push(`${field} has no reported value to support the claim`);
  }

  return evidence;
}

/** The evidence, or why the reference does not resolve. */
function resolveReference(
  reference: EvidenceReference,
  club: AvailableClubEvidence,
): AnalysisEvidence | string {
  switch (reference.kind) {
    case 'team_metric': {
      const [category, key] = reference.metric.split('.');
      const metrics = club.tactical.metrics as unknown as Record<
        string,
        Record<
          string,
          {
            total?: number | null;
            perMatch?: number | null;
            value?: number | null;
            coverage: TeamMetricCoverage;
          }
        >
      >;
      const statistic = metrics[category]?.[key];
      const value = {
        total: statistic?.total,
        per_match: statistic?.perMatch,
        value: statistic?.value,
      }[reference.measure];

      return value === undefined
        ? `${reference.metric} (${reference.measure}) is not in the tactical profile`
        : {
            kind: 'team_metric',
            metric: reference.metric,
            measure: reference.measure,
            value,
            coverage: { ...statistic.coverage },
          };
    }
    case 'formation': {
      const { frequencies, matchesWithFormation } = club.tactical.formations;
      const found = frequencies.find(
        (item) => item.formation === reference.formation,
      );

      return found
        ? {
            kind: 'formation',
            formation: found.formation,
            matches: found.matches,
            matchesWithFormation,
          }
        : `formation "${reference.formation}" was not observed`;
    }
    case 'position_usage': {
      const { positions, unknown } = club.squad.positionalAnalysis;
      const found =
        reference.position === 'unknown'
          ? unknown
          : positions.find((item) => item.position === reference.position);

      return found
        ? {
            kind: 'position_usage',
            position: found.position,
            totalStarts: found.totalStarts,
            distinctPlayers: found.distinctPlayers,
            matchesWithStarter: found.matchesWithStarter,
            clubMatches: club.squad.coverage.clubMatches,
          }
        : `no usage of position "${reference.position}" was reported`;
    }
    case 'player_metric':
      return resolvePlayerMetric(reference, club);
  }
}

/**
 * Only for the club's own observed players. Performance metrics need the
 * player's statistics to have been retrieved for this club and scope; the
 * squad analysis shows the agent appearance counts and minutes only.
 */
function resolvePlayerMetric(
  { playerId, metric }: Extract<EvidenceReference, { kind: 'player_metric' }>,
  club: AvailableClubEvidence,
): PlayerMetricEvidence | string {
  const member = club.squad.observedSquad.find(
    (item) => item.playerId === playerId,
  );

  if (!member) {
    return `player ${playerId} is not in the club's observed squad`;
  }

  const statistic = readPerformanceStatistic(metric, member);

  if (statistic.coverage === null) {
    return { kind: 'player_metric', playerId, statistic };
  }

  const retrieved = club.playerStatistics.get(playerId);

  return retrieved
    ? {
        kind: 'player_metric',
        playerId,
        statistic: readPerformanceStatistic(metric, retrieved),
      }
    : `${metric} of player ${playerId} was not retrieved for the requested club, season and league scope`;
}

function isReported(
  evidence: AnalysisEvidence,
  club: AvailableClubEvidence,
): boolean {
  switch (evidence.kind) {
    case 'team_metric':
      return evidence.value !== null;
    case 'formation':
      return true;
    case 'position_usage':
      // Without line-ups, zero starts means unobserved rather than none.
      return club.squad.coverage.matchesWithLineups > 0;
    case 'player_metric':
      return evidence.statistic.value !== null;
  }
}

// --- Shared ------------------------------------------------------------------

/**
 * Unexpected tool failures that no identical call made up for. Calls a tool
 * refused (invalid input, unknown id) are the agent's to correct.
 */
export function unexpectedFailures(run: AgentRunEvidence): AgentToolFailure[] {
  const key = (item: AgentToolExecution | AgentToolFailure) =>
    `${item.toolName} ${JSON.stringify(item.input)}`;
  const succeeded = new Set(run.successfulTools.map(key));

  return (run.failedTools ?? []).filter(
    (item) => item.code === 'internal' && !succeeded.has(key(item)),
  );
}

function evidenceOf<Name extends keyof FootballToolEvidence>(
  run: AgentRunEvidence,
  toolName: Name,
): FootballToolEvidence[Name][] {
  return run.successfulTools
    .map((execution) => footballEvidence(execution, toolName))
    .filter((item) => item !== null);
}

/** The latest of several results of one query, which must all agree. */
export function agreed<T>(items: readonly T[], description: string): T | null {
  if (!allSame(items)) {
    throw new TransferAnalysisFailedError('inconsistent_evidence', [
      `${description} changed during the analysis`,
    ]);
  }

  return items.at(-1) ?? null;
}

/**
 * Compares by content. Numbers are compared to 10 significant digits:
 * PostgreSQL may sum floating point values in a different order each time.
 */
function allSame(items: readonly unknown[]): boolean {
  const serialise = (item: unknown) =>
    JSON.stringify(item, (_key, value: unknown) =>
      typeof value === 'number' ? Number(value.toPrecision(10)) : value,
    );

  return new Set(items.map(serialise)).size <= 1;
}

/** Whether the text contains a name of at least two words, as whole words. */
export function mentionsName(text: string, name: string): boolean {
  if (!/\S\s+\S/.test(name)) {
    return false;
  }

  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
    'iu',
  ).test(text);
}
