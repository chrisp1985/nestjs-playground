import { describe, expect, it, vi } from 'vitest';
import type {
  TransferCandidateSearchRequest,
  TransferCandidateSearchResult,
} from '../../recruitment/transfer-candidate.dto.js';
import {
  OBSERVED_POSITIONS,
  type ObservedPosition,
} from '../../squad/position-mapping.js';
import { scoringProfileFor } from '../scoring/suitability-profiles.js';
import type { TransferAnalysisCriteria } from '../transfer-analysis.dto.js';
import {
  MAX_CONCURRENT_SEARCHES,
  mergeInTurn,
  RecruitmentPoolService,
} from './recruitment-pool.service.js';

const SCORABLE_POSITIONS = OBSERVED_POSITIONS.filter(
  (position) => scoringProfileFor(position).status === 'supported',
);

const criteria: TransferAnalysisCriteria = {
  clubId: 'c_home',
  season: '2026/2027',
  leagueId: null,
  recruitmentLeagueIds: ['l_1'],
  recommendationCount: 3,
  positions: null,
};

function setup(
  limit: number,
  answer: (request: TransferCandidateSearchRequest) => {
    total: number;
    ids: string[];
  },
) {
  const searchCandidates = vi.fn(
    async (request: TransferCandidateSearchRequest) => {
      const { total, ids } = answer(request);

      return {
        totalEligibleCandidates: total,
        returnedCandidates: ids.length,
        candidates: ids.map((playerId, index) => ({
          rank: index + 1,
          sortValue: index,
          playerId,
          positions: { matchedRequestedPositions: request.positions },
        })),
        dataCoverage: { matches: 10 },
        exclusion: null,
      } as unknown as TransferCandidateSearchResult;
    },
  );
  const service = new RecruitmentPoolService({ searchCandidates }, limit);

  return {
    searchCandidates,
    gather: (
      positions: ObservedPosition[],
      signal = new AbortController().signal,
    ) => service.gather(criteria, positions, signal),
  };
}

describe('RecruitmentPoolService', () => {
  it('searches once when the pool holds everybody eligible', async () => {
    const { gather, searchCandidates } = setup(3, () => ({
      total: 2,
      ids: ['b', 'a'],
    }));
    const pool = await gather(['striker']);

    expect(searchCandidates.mock.calls).toEqual([
      [
        {
          season: '2026/2027',
          leagueIds: ['l_1'],
          positions: ['striker'],
          excludeClubId: 'c_home',
          minMinutes: 180,
          limit: 3,
        },
      ],
    ]);
    expect(pool.roles).toEqual([
      {
        status: 'searched',
        position: 'striker',
        searchedBy: ['minutesPlayed'],
        eligiblePlayers: 2,
        playerIds: ['b', 'a'],
        truncated: false,
      },
    ]);
    expect(pool.candidates.map((item) => item.playerId)).toEqual(['a', 'b']);
  });

  it('merges further metric searches within the limit, and stays truncated', async () => {
    const lists: Record<string, string[]> = {
      minutesPlayed: ['a', 'b', 'c'],
      'expectedGoals.per90': ['x', 'a', 'y'],
      'goals.per90': ['z', 'x', 'b'],
    };
    const { gather, searchCandidates } = setup(3, ({ sort }) => ({
      total: 9,
      ids: lists[sort?.metric ?? 'minutesPlayed'],
    }));
    const pool = await gather(['striker']);

    expect(searchCandidates).toHaveBeenCalledTimes(3);
    // Tiny samples may not lead a metric search.
    expect(searchCandidates.mock.calls[1][0].coverageRequirements).toEqual([
      expect.objectContaining({
        metric: 'expectedGoals.per90',
        minMatches: expect.any(Number),
        minMinutes: expect.any(Number),
      }),
    ]);
    expect(pool.roles[0]).toMatchObject({
      searchedBy: Object.keys(lists),
      eligiblePlayers: 9,
      playerIds: ['a', 'x', 'z'],
      truncated: true,
    });
    // Only pooled players are passed on.
    expect(pool.candidates.map((item) => item.playerId)).toEqual([
      'a',
      'x',
      'z',
    ]);
  });

  it('pools a player of two roles once, and searches no unsupported role', async () => {
    const { gather, searchCandidates } = setup(5, () => ({
      total: 1,
      ids: ['a'],
    }));
    const pool = await gather(['goalkeeper', 'striker', 'centre_back']);

    expect(searchCandidates).toHaveBeenCalledTimes(2);
    expect(pool.roles.map((role) => [role.position, role.status])).toEqual([
      ['goalkeeper', 'unsupported'],
      ['striker', 'searched'],
      ['centre_back', 'searched'],
    ]);
    expect(pool.candidates).toHaveLength(1);
  });

  it('bounds the searches for every role, and those in flight', async () => {
    let running = 0;
    let most = 0;
    const { gather, searchCandidates } = setup(1, () => ({
      total: 5,
      ids: ['a'],
    }));
    const answer = searchCandidates.getMockImplementation()!;

    searchCandidates.mockImplementation(async (request) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;

      return answer(request);
    });

    await gather(SCORABLE_POSITIONS);

    expect(searchCandidates).toHaveBeenCalledTimes(
      3 * SCORABLE_POSITIONS.length,
    );
    expect(most).toBe(MAX_CONCURRENT_SEARCHES);
  });

  it('starts no further search after the deadline or a failure', async () => {
    const controller = new AbortController();
    const aborted = setup(1, () => {
      controller.abort(new Error('too late'));

      return { total: 5, ids: ['a'] };
    });

    await expect(
      aborted.gather(SCORABLE_POSITIONS, controller.signal),
    ).rejects.toThrow('too late');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(aborted.searchCandidates.mock.calls.length).toBeLessThanOrEqual(
      MAX_CONCURRENT_SEARCHES,
    );

    const failing = setup(1, () => {
      throw new Error('no database');
    });

    await expect(failing.gather(SCORABLE_POSITIONS)).rejects.toThrow(
      'no database',
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(failing.searchCandidates.mock.calls.length).toBeLessThanOrEqual(
      MAX_CONCURRENT_SEARCHES,
    );
  });

  it.each([0, 51, 1.5])('rejects a limit of %j', (limit) => {
    expect(() => setup(limit, () => ({ total: 0, ids: [] }))).toThrow(
      'from 1 to 50',
    );
  });
});

describe('mergeInTurn', () => {
  it('takes the best of each list first, without repeats', () => {
    expect(mergeInTurn([['a', 'b'], ['b', 'c', 'd'], []], 3)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(mergeInTurn([], 3)).toEqual([]);
  });
});
