import {
  classifyStartingPosition,
  positionOrder,
  UNKNOWN_POSITION,
  type ObservedPositionOrUnknown,
  type PositionClassification,
} from './position-mapping.js';
import type {
  FormationCount,
  PlayerPositionFrequency,
  PositionIdCount,
  Share,
} from './squad-analysis.dto.js';
import type { StartingSlotRow } from './squad-analysis.query.js';

/*
 * Per-player starting position frequencies, shared by squad analysis and
 * transfer candidate search so that "primary" and "secondary" observed
 * positions mean the same thing everywhere. Pure.
 */

export type ClassifiedSlot = StartingSlotRow & PositionClassification;

export function classifySlots(
  slots: readonly StartingSlotRow[],
): ClassifiedSlot[] {
  return slots.map((slot) => ({
    ...slot,
    ...classifyStartingPosition(slot.positionId),
  }));
}

export interface PlayerPositionSummary {
  /** Starting slots observed, whatever the position evidence. */
  lineupStarts: number;
  /**
   * The most frequent known starting position; null without one. Ties go to
   * the most recent start, then pitch order, and are flagged in `primaryTied`.
   */
  primary: PlayerPositionFrequency | null;
  primaryTied: boolean;
  /** Other known starting positions, most frequent first. */
  secondary: PlayerPositionFrequency[];
  /** Starts whose position is unknown (missing or unrecognised id). */
  unknown: PlayerPositionFrequency | null;
}

/** Summarises one player's starting slots. */
export function summarisePlayerPositions(
  slots: readonly ClassifiedSlot[],
): PlayerPositionSummary {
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
  slots: readonly ClassifiedSlot[],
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

// --- Helpers -----------------------------------------------------------------

export function share(count: number, of: number): Share {
  return {
    count,
    of,
    percentage: of === 0 ? null : Math.round((count / of) * 1000) / 10,
  };
}

export function groupBy<T, K>(
  items: readonly T[],
  key: (item: T) => K,
): Map<K, T[]> {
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

export function latest(slots: readonly { kickoffAt: Date }[]): Date {
  return new Date(Math.max(...slots.map((slot) => slot.kickoffAt.getTime())));
}

export function countPositionIds(
  slots: readonly ClassifiedSlot[],
): PositionIdCount[] {
  return [...groupBy(slots, (slot) => slot.positionId)]
    .map(([positionId, group]) => ({ positionId, starts: group.length }))
    .sort(
      (a, b) =>
        b.starts - a.starts ||
        (a.positionId ?? Infinity) - (b.positionId ?? Infinity),
    );
}

export function countFormations(
  formations: (string | null)[],
): FormationCount[] {
  return [...groupBy(formations, (formation) => formation)]
    .map(([formation, group]) => ({ formation, matches: group.length }))
    .sort(
      (a, b) =>
        b.matches - a.matches ||
        (a.formation === null ? 1 : 0) - (b.formation === null ? 1 : 0) ||
        (a.formation ?? '').localeCompare(b.formation ?? ''),
    );
}
