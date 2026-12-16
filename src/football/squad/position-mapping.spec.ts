import { describe, expect, it } from 'vitest';
import {
  classifyStartingPosition,
  OBSERVED_POSITIONS,
  POSITION_LABELS,
  POSITION_MAPPING_DESCRIPTION,
  positionOrder,
  PROVISIONAL_POSITION_MAP,
  type ObservedPosition,
} from './position-mapping.js';

describe('position mapping', () => {
  const expected: [ObservedPosition, number[]][] = [
    ['goalkeeper', [11]],
    ['right_back', [32]],
    ['centre_back', [33, 34, 35, 36, 37]],
    ['left_back', [38]],
    ['right_wing_back', [51, 62]],
    ['left_wing_back', [59, 68]],
    ['central_midfield', [64, 66, 73, 75, 77]],
    ['right_wing', [83]],
    ['attacking_midfield', [84, 85, 86]],
    ['left_wing', [87]],
    ['striker', [104, 105, 106, 115]],
  ];

  it.each(expected)('maps %s ids %o', (position, ids) => {
    for (const positionId of ids) {
      expect(classifyStartingPosition(positionId)).toEqual({
        positionId,
        position,
        evidence: 'mapped',
      });
    }
  });

  it('maps exactly the provisional ids and nothing else', () => {
    expect([...PROVISIONAL_POSITION_MAP.keys()].sort((a, b) => a - b)).toEqual(
      expected.flatMap(([, ids]) => ids).sort((a, b) => a - b),
    );
  });

  it.each([0, 1, 2, 3, 12, 63, 999, -1])(
    'reports unrecognised id %i as unknown, keeping the id',
    (positionId) => {
      expect(classifyStartingPosition(positionId)).toEqual({
        positionId,
        position: 'unknown',
        evidence: 'unrecognised_position_id',
      });
    },
  );

  it('reports a missing id as unknown', () => {
    expect(classifyStartingPosition(null)).toEqual({
      positionId: null,
      position: 'unknown',
      evidence: 'missing_position_id',
    });
  });

  it('labels every position, including unknown', () => {
    expect(Object.keys(POSITION_LABELS).sort()).toEqual(
      [...OBSERVED_POSITIONS, 'unknown'].sort(),
    );
    expect(POSITION_LABELS.right_wing_back).toBe('Right wing-back');
    expect(POSITION_LABELS.unknown).toBe('Unknown');
  });

  it('orders positions back to front with unknown last', () => {
    expect(positionOrder('goalkeeper')).toBe(0);
    expect(positionOrder('striker')).toBe(OBSERVED_POSITIONS.length - 1);
    expect(positionOrder('unknown')).toBe(OBSERVED_POSITIONS.length);
  });

  it('declares itself provisional', () => {
    expect(POSITION_MAPPING_DESCRIPTION.status).toBe('provisional');
  });
});
