import { Injectable } from '@nestjs/common';
import {
  emptyPlayerAggregate,
  type PlayerAggregate,
} from '../statistics/player-aggregation.query.js';
import { toPlayerStatisticsSections } from '../statistics/player-statistics.service.js';
import {
  classifyStartingPosition,
  OBSERVED_POSITIONS,
  POSITION_LABELS,
  POSITION_MAPPING_DESCRIPTION,
  positionOrder,
  UNKNOWN_POSITION,
  type ObservedPositionOrUnknown,
  type PositionClassification,
} from './position-mapping.js';
import type {
  ClubMatchSummary,
  FormationCount,
  ObservedSquadPlayer,
  PlayerObservedPositions,
  PlayerPositionFrequency,
  PositionAnalysis,
  PositionalAnalysis,
  PositionIdCount,
  Share,
  SquadAnalysis,
  SquadAnalysisQuery,
  SquadAnalysisScope,
  SquadDataCoverage,
  SquadLimitation,
} from './squad-analysis.dto.js';
import type {
  SquadMemberRow,
  StartingSlotRow,
} from './squad-analysis.query.js';
import {
  SquadAnalysisRepository,
  type SquadEvidence,
} from './squad-analysis.repository.js';

/** Raised before any database work for a malformed query. */
export class InvalidSquadAnalysisQueryError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid squad analysis query: ${reason}`);
    this.name = 'InvalidSquadAnalysisQueryError';
  }
}

/**
 * An evidence-based description of the squad a club has been observed using
 * in its ingested matches: who was named, who played, which formation slots
 * they started in and how starts are spread within each position. Reads only
 * locally ingested data, and reports evidence without judging it: no squad
 * membership, availability or depth conclusions are drawn.
 */
@Injectable()
export class SquadAnalysisService {
  constructor(private readonly repository: SquadAnalysisRepository) {}

  /** Null when the club id is unknown. */
  async analyseSquad(query: SquadAnalysisQuery): Promise<SquadAnalysis | null> {
    const { clubId, scope } = normaliseQuery(query);
    const evidence = await this.repository.loadEvidence({ clubId, ...scope });

    return evidence ? buildSquadAnalysis(scope, evidence) : null;
  }
}

type ClassifiedSlot = StartingSlotRow & PositionClassification;

/** Assembles the analysis from the loaded evidence. Pure. */
export function buildSquadAnalysis(
  scope: SquadAnalysisScope,
  evidence: SquadEvidence,
): SquadAnalysis {
  const clubMatches = evidence.matches.length;
  const slots: ClassifiedSlot[] = evidence.startingSlots.map((slot) => ({
    ...slot,
    ...classifyStartingPosition(slot.positionId),
  }));
  const members = new Map(
    evidence.members.map((member) => [member.playerId, member]),
  );
  const nameOf = (playerId: string): string => {
    const member = members.get(playerId);

    if (!member) {
      throw new Error(
        `Starter "${playerId}" is missing from the matchday squad evidence`,
      );
    }

    return member.name;
  };

  const coverage = buildCoverage(evidence, slots);

  return {
    club: {
      clubId: evidence.club.clubId,
      name: evidence.club.name,
      imageUrl: evidence.club.imageUrl,
    },
    scope,
    matches: buildMatchSummary(evidence),
    observedSquad: buildObservedSquad(evidence, slots, clubMatches),
    positionalAnalysis: buildPositionalAnalysis(slots, clubMatches, nameOf),
    positionMapping: POSITION_MAPPING_DESCRIPTION,
    coverage,
    limitations: buildLimitations(coverage),
  };
}

// --- Matches -----------------------------------------------------------------

function buildMatchSummary({ matches }: SquadEvidence): ClubMatchSummary {
  const kickoffs = matches.map((match) => match.kickoffAt.getTime());

  return {
    total: matches.length,
    earliestKickoffAt: kickoffs.length ? new Date(Math.min(...kickoffs)) : null,
    latestKickoffAt: kickoffs.length ? new Date(Math.max(...kickoffs)) : null,
    leagueIds: [...new Set(matches.map((match) => match.leagueId))].sort(),
    formations: countFormations(matches.map((match) => match.formation)),
  };
}

// --- Observed squad ----------------------------------------------------------

function buildObservedSquad(
  evidence: SquadEvidence,
  slots: ClassifiedSlot[],
  clubMatches: number,
): ObservedSquadPlayer[] {
  const aggregates = new Map(
    evidence.aggregates.map((aggregate) => [aggregate.playerId, aggregate]),
  );
  const slotsByPlayer = groupBy(slots, (slot) => slot.playerId);

  return evidence.members
    .map((member) =>
      buildSquadPlayer(
        member,
        aggregates.get(member.playerId) ??
          emptyPlayerAggregate(member.playerId),
        slotsByPlayer.get(member.playerId) ?? [],
        clubMatches,
      ),
    )
    .sort(compareSquadPlayers);
}

function buildSquadPlayer(
  member: SquadMemberRow,
  aggregate: PlayerAggregate,
  slots: ClassifiedSlot[],
  clubMatches: number,
): ObservedSquadPlayer {
  return {
    playerId: member.playerId,
    name: member.name,
    imageUrl: member.imageUrl,
    status: aggregate.appearances > 0 ? 'appeared' : 'named_without_appearance',
    matchdaySquads: {
      matches: member.matchdaySquads,
      withoutAppearance: member.withoutAppearance,
      mostRecentKickoffAt: member.mostRecentNamedAt,
    },
    mostRecentAppearanceAt: member.mostRecentAppearanceAt,
    positions: buildPlayerPositions(slots, clubMatches),
    ...toPlayerStatisticsSections(aggregate),
  };
}

function buildPlayerPositions(
  slots: ClassifiedSlot[],
  clubMatches: number,
): PlayerObservedPositions {
  const lineupStarts = slots.length;
  const frequencies = [...groupBy(slots, (slot) => slot.position)].map(
    ([position, positionSlots]) =>
      buildPositionFrequency(position, positionSlots, lineupStarts),
  );
  const known = frequencies
    .filter((frequency) => frequency.position !== UNKNOWN_POSITION)
    .sort(
      (a, b) =>
        b.starts - a.starts ||
        b.mostRecentStartAt.getTime() - a.mostRecentStartAt.getTime() ||
        positionOrder(a.position) - positionOrder(b.position),
    );

  return {
    lineupStarts,
    shareOfClubMatchesStarted: share(
      new Set(slots.map((slot) => slot.matchId)).size,
      clubMatches,
    ),
    primary: known[0] ?? null,
    primaryTied: known.length > 1 && known[0].starts === known[1].starts,
    secondary: known.slice(1),
    unknown:
      frequencies.find(
        (frequency) => frequency.position === UNKNOWN_POSITION,
      ) ?? null,
  };
}

function buildPositionFrequency(
  position: ObservedPositionOrUnknown,
  slots: ClassifiedSlot[],
  lineupStarts: number,
): PlayerPositionFrequency {
  return {
    position,
    starts: slots.length,
    shareOfStarts: share(slots.length, lineupStarts),
    positionIds: countPositionIds(slots),
    formations: countFormations(slots.map((slot) => slot.formation)),
    mostRecentStartAt: latest(slots),
  };
}

function compareSquadPlayers(
  a: ObservedSquadPlayer,
  b: ObservedSquadPlayer,
): number {
  const rank = (player: ObservedSquadPlayer) =>
    player.status === 'appeared' ? 0 : 1;

  return (
    rank(a) - rank(b) ||
    b.appearances.starts - a.appearances.starts ||
    b.appearances.matches - a.appearances.matches ||
    (b.appearances.minutesPlayed.total ?? 0) -
      (a.appearances.minutesPlayed.total ?? 0) ||
    a.name.localeCompare(b.name) ||
    a.playerId.localeCompare(b.playerId)
  );
}

// --- Positional analysis -----------------------------------------------------

function buildPositionalAnalysis(
  slots: ClassifiedSlot[],
  clubMatches: number,
  nameOf: (playerId: string) => string,
): PositionalAnalysis {
  const byPosition = groupBy(slots, (slot) => slot.position);
  const unknownSlots = byPosition.get(UNKNOWN_POSITION) ?? [];

  return {
    positions: OBSERVED_POSITIONS.map((position) =>
      analysePosition(
        position,
        byPosition.get(position) ?? [],
        clubMatches,
        nameOf,
      ),
    ),
    unknown: unknownSlots.length
      ? analysePosition(UNKNOWN_POSITION, unknownSlots, clubMatches, nameOf)
      : null,
    unknownEvidence: {
      missingPositionId: unknownSlots.filter(
        (slot) => slot.evidence === 'missing_position_id',
      ).length,
      unrecognisedPositionIds: countPositionIds(
        unknownSlots.filter(
          (slot) => slot.evidence === 'unrecognised_position_id',
        ),
      ),
    },
  };
}

function analysePosition(
  position: ObservedPositionOrUnknown,
  slots: ClassifiedSlot[],
  clubMatches: number,
  nameOf: (playerId: string) => string,
): PositionAnalysis {
  const players = [...groupBy(slots, (slot) => slot.playerId)]
    .map(([playerId, playerSlots]) => ({
      playerId,
      name: nameOf(playerId),
      starts: playerSlots.length,
      shareOfPositionStarts: share(playerSlots.length, slots.length),
      shareOfClubMatches: share(playerSlots.length, clubMatches),
      mostRecentStartAt: latest(playerSlots),
    }))
    .sort(
      (a, b) =>
        b.starts - a.starts ||
        b.mostRecentStartAt.getTime() - a.mostRecentStartAt.getTime() ||
        a.name.localeCompare(b.name) ||
        a.playerId.localeCompare(b.playerId),
    );

  return {
    position,
    label: POSITION_LABELS[position],
    distinctPlayers: players.length,
    totalStarts: slots.length,
    matchesWithStarter: new Set(slots.map((slot) => slot.matchId)).size,
    positionIds: countPositionIds(slots),
    players,
  };
}

// --- Coverage and limitations -----------------------------------------------

function buildCoverage(
  { matches, members }: SquadEvidence,
  slots: ClassifiedSlot[],
): SquadDataCoverage {
  const countSlots = (evidence: ClassifiedSlot['evidence']) =>
    slots.filter((slot) => slot.evidence === evidence).length;
  const sumMembers = (field: keyof SquadMemberRow) =>
    members.reduce((sum, member) => sum + Number(member[field]), 0);

  return {
    clubMatches: matches.length,
    matchesWithTeamStatistics: matches.filter((m) => m.hasTeamStatistics)
      .length,
    matchesWithFormation: matches.filter((m) => m.formation !== null).length,
    matchesWithLineups: matches.filter((m) => m.hasLineups).length,
    matchesWithPlayerStatistics: matches.filter((m) => m.hasPlayerStatistics)
      .length,
    startingSlots: {
      total: slots.length,
      mappedPosition: countSlots('mapped'),
      missingPositionId: countSlots('missing_position_id'),
      unrecognisedPositionId: countSlots('unrecognised_position_id'),
    },
    matchdaySquadEntries: {
      total: sumMembers('matchdaySquads'),
      withoutLineupEntry: sumMembers('withoutLineupEntry'),
      withoutPlayerStatistics: sumMembers('withoutPlayerStatistics'),
    },
  };
}

const STANDING_LIMITATIONS: readonly SquadLimitation[] = [
  {
    code: 'observed_not_authoritative_squad',
    message:
      'The observed squad lists players named in ingested matchday squads. It is not the club’s registered or current squad, and players who were never named in an ingested match are absent.',
  },
  {
    code: 'historical_membership_not_current',
    message:
      'An appearance shows the player represented the club in that match; it does not establish that the player is still at the club.',
  },
  {
    code: 'absence_not_interpreted',
    message:
      'Missing appearances are not interpreted: no injury, suspension, contract, transfer, loan or selection status is inferred from them.',
  },
  {
    code: 'formation_slot_not_natural_position',
    message:
      'Positions are the formation slots players started in. They are not natural or preferred positions.',
  },
  {
    code: 'minutes_not_attributed_to_positions',
    message:
      'Minutes are not attributed to positions: substitutions and tactical changes can move players after kick-off, so only the starting slot is known.',
  },
  {
    code: 'provisional_position_mapping',
    message:
      'Position ids are mapped with a provisional table inferred from ingested matches, not an authoritative provider catalogue. Unrecognised ids are reported as unknown.',
  },
  {
    code: 'no_depth_judgement',
    message:
      'Positional counts and start distributions are evidence only; no judgement is made about whether depth in any position is adequate.',
  },
];

function buildLimitations(coverage: SquadDataCoverage): SquadLimitation[] {
  const limitations = [...STANDING_LIMITATIONS];
  const total = coverage.clubMatches;

  if (total === 0) {
    limitations.push({
      code: 'no_ingested_matches',
      message:
        'No ingested matches involve the club in this scope, so nothing about its squad has been observed.',
    });

    return limitations;
  }

  const withoutLineups = total - coverage.matchesWithLineups;

  if (withoutLineups > 0) {
    limitations.push({
      code: 'matches_without_lineups',
      message: `${withoutLineups} of ${total} ingested matches have no line-up for the club; starts and positions in them are not observed.`,
    });
  }

  const withoutStatistics = total - coverage.matchesWithPlayerStatistics;

  if (withoutStatistics > 0) {
    limitations.push({
      code: 'matches_without_player_statistics',
      message: `${withoutStatistics} of ${total} ingested matches have no player statistics for the club; appearances, minutes and metrics in them are not observed.`,
    });
  }

  const {
    missingPositionId,
    unrecognisedPositionId,
    total: slots,
  } = coverage.startingSlots;

  if (missingPositionId + unrecognisedPositionId > 0) {
    limitations.push({
      code: 'unknown_starting_positions',
      message: `${missingPositionId + unrecognisedPositionId} of ${slots} starting slots have no usable position (${missingPositionId} without a position id, ${unrecognisedPositionId} with an unrecognised id) and are reported as unknown.`,
    });
  }

  const lineupOnly = coverage.matchdaySquadEntries.withoutPlayerStatistics;

  if (lineupOnly > 0) {
    limitations.push({
      code: 'lineup_entries_without_statistics',
      message: `${lineupOnly} matchday squad entries have a line-up entry but no player statistics. They count towards starts by position but not towards appearances, minutes or metrics.`,
    });
  }

  return limitations;
}

// --- Helpers -----------------------------------------------------------------

export function share(count: number, of: number): Share {
  return {
    count,
    of,
    percentage: of === 0 ? null : Math.round((count / of) * 1000) / 10,
  };
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();

  for (const item of items) {
    const group = groups.get(key(item));

    if (group) {
      group.push(item);
    } else {
      groups.set(key(item), [item]);
    }
  }

  return groups;
}

function latest(slots: readonly { kickoffAt: Date }[]): Date {
  return new Date(Math.max(...slots.map((slot) => slot.kickoffAt.getTime())));
}

function countPositionIds(slots: readonly ClassifiedSlot[]): PositionIdCount[] {
  return [...groupBy(slots, (slot) => slot.positionId)]
    .map(([positionId, group]) => ({ positionId, starts: group.length }))
    .sort(
      (a, b) =>
        b.starts - a.starts ||
        (a.positionId ?? Infinity) - (b.positionId ?? Infinity),
    );
}

function countFormations(formations: (string | null)[]): FormationCount[] {
  return [...groupBy(formations, (formation) => formation)]
    .map(([formation, group]) => ({ formation, matches: group.length }))
    .sort(
      (a, b) =>
        b.matches - a.matches ||
        (a.formation === null ? 1 : 0) - (b.formation === null ? 1 : 0) ||
        (a.formation ?? '').localeCompare(b.formation ?? ''),
    );
}

function normaliseQuery(query: SquadAnalysisQuery): {
  clubId: string;
  scope: SquadAnalysisScope;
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
    throw new InvalidSquadAnalysisQueryError(
      `${field} must be a non-empty string`,
    );
  }

  return value;
}
