/*
 * The single mapping from provider formation position ids to observed
 * positions.
 *
 * PROVISIONAL. The provider (PitchAPI) publishes no position catalogue, and
 * neither its response types nor any project documentation define one. This
 * mapping was inferred from the six ingested 2026/2027 matches (formations
 * 4-2-3-1, 3-4-2-1 and 5-3-2) by reading each starter's position id against
 * their formation and pitch coordinates. Ids outside the table are never
 * guessed: they classify as `unknown`, with the raw id kept.
 *
 * Scope of the mapping:
 *
 * - It applies to starting line-up slots only. Substitutes carry a separate
 *   code (ids 0 to 3 observed, with pitch coordinates 0,0) that is not a
 *   formation slot and is not interpreted here.
 * - A slot is where a player was placed in one match's formation, not their
 *   natural or best position, and not where they spent the match: tactical
 *   changes and substitutions move players after kick-off.
 */

/** Positions in the provisional mapping, in pitch order (back to front). */
export const OBSERVED_POSITIONS = [
  'goalkeeper',
  'right_back',
  'centre_back',
  'left_back',
  'right_wing_back',
  'left_wing_back',
  'central_midfield',
  'right_wing',
  'attacking_midfield',
  'left_wing',
  'striker',
] as const;

export type ObservedPosition = (typeof OBSERVED_POSITIONS)[number];

export const UNKNOWN_POSITION = 'unknown';

export type ObservedPositionOrUnknown =
  ObservedPosition | typeof UNKNOWN_POSITION;

export const POSITION_LABELS: Readonly<
  Record<ObservedPositionOrUnknown, string>
> = {
  goalkeeper: 'Goalkeeper',
  right_back: 'Right-back',
  centre_back: 'Centre-back',
  left_back: 'Left-back',
  right_wing_back: 'Right wing-back',
  left_wing_back: 'Left wing-back',
  central_midfield: 'Central midfield',
  right_wing: 'Right wing',
  attacking_midfield: 'Attacking midfield',
  left_wing: 'Left wing',
  striker: 'Striker',
  unknown: 'Unknown',
};

const POSITION_IDS: Readonly<Record<ObservedPosition, readonly number[]>> = {
  goalkeeper: [11],
  right_back: [32],
  centre_back: [33, 34, 35, 36, 37],
  left_back: [38],
  right_wing_back: [51, 62],
  left_wing_back: [59, 68],
  central_midfield: [64, 66, 73, 75, 77],
  right_wing: [83],
  attacking_midfield: [84, 85, 86],
  left_wing: [87],
  striker: [104, 105, 106, 115],
};

/** Provider formation position id to observed position. */
export const PROVISIONAL_POSITION_MAP: ReadonlyMap<number, ObservedPosition> =
  buildPositionMap(POSITION_IDS);

export const POSITION_MAPPING_DESCRIPTION = {
  status: 'provisional',
  source:
    'Inferred from formation positions and pitch coordinates in six ingested 2026/2027 matches; the provider publishes no authoritative position catalogue.',
  appliesTo:
    'Starting line-up formation slots only; substitute position codes are not interpreted.',
  caveat:
    'A formation slot in one match is not evidence of a natural position, and players may move after kick-off.',
} as const;

export type PositionMappingDescription = typeof POSITION_MAPPING_DESCRIPTION;

/**
 * Why a starting slot has the position it has:
 * - mapped: the id is in the provisional mapping.
 * - missing_position_id: the provider reported no position id.
 * - unrecognised_position_id: the id is not in the mapping.
 */
export type PositionEvidence =
  'mapped' | 'missing_position_id' | 'unrecognised_position_id';

export interface PositionClassification {
  /** The provider's id, unchanged. */
  positionId: number | null;
  position: ObservedPositionOrUnknown;
  evidence: PositionEvidence;
}

export function classifyStartingPosition(
  positionId: number | null,
): PositionClassification {
  if (positionId === null) {
    return {
      positionId,
      position: UNKNOWN_POSITION,
      evidence: 'missing_position_id',
    };
  }

  const position = PROVISIONAL_POSITION_MAP.get(positionId);

  return position === undefined
    ? {
        positionId,
        position: UNKNOWN_POSITION,
        evidence: 'unrecognised_position_id',
      }
    : { positionId, position, evidence: 'mapped' };
}

/** Pitch order, with `unknown` last; for stable sorting. */
export function positionOrder(position: ObservedPositionOrUnknown): number {
  const index = (OBSERVED_POSITIONS as readonly string[]).indexOf(position);

  return index === -1 ? OBSERVED_POSITIONS.length : index;
}

function buildPositionMap(
  idsByPosition: Readonly<Record<ObservedPosition, readonly number[]>>,
): ReadonlyMap<number, ObservedPosition> {
  const map = new Map<number, ObservedPosition>();

  for (const position of OBSERVED_POSITIONS) {
    for (const id of idsByPosition[position]) {
      const existing = map.get(id);

      if (existing !== undefined) {
        throw new Error(
          `Position id ${id} is mapped to both ${existing} and ${position}`,
        );
      }

      map.set(id, position);
    }
  }

  return map;
}
