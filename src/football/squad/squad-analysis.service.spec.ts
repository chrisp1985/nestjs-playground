import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyPlayerAggregate } from '../statistics/player-aggregation.query.js';
import type { SquadAnalysisScope } from './squad-analysis.dto.js';
import type {
  ClubMatchRow,
  SquadMemberRow,
  StartingSlotRow,
} from './squad-analysis.query.js';
import type {
  SquadAnalysisRepository,
  SquadEvidence,
} from './squad-analysis.repository.js';
import {
  buildSquadAnalysis,
  InvalidSquadAnalysisQueryError,
  share,
  SquadAnalysisService,
} from './squad-analysis.service.js';

// Database behaviour is covered by test/squad-analysis.e2e-spec.ts; these
// tests cover validation and how evidence is assembled into the analysis.
describe('SquadAnalysisService', () => {
  const scope: SquadAnalysisScope = { season: '2026/2027', leagueId: null };
  const club = { clubId: 'c_1', name: 'Synthetic FC', imageUrl: null };

  const day = (n: number) => new Date(Date.UTC(2026, 7, n, 15));

  function matchRow(n: number, overrides: Partial<ClubMatchRow> = {}) {
    return {
      matchId: `m_${n}`,
      leagueId: 'l_1',
      kickoffAt: day(n),
      hasTeamStatistics: true,
      formation: '4-2-3-1',
      hasLineups: true,
      hasPlayerStatistics: true,
      ...overrides,
    } satisfies ClubMatchRow;
  }

  function member(
    playerId: string,
    overrides: Partial<SquadMemberRow> = {},
  ): SquadMemberRow {
    return {
      playerId,
      name: `Player ${playerId}`,
      imageUrl: null,
      matchdaySquads: 1,
      withoutAppearance: 0,
      withoutLineupEntry: 0,
      withoutPlayerStatistics: 0,
      mostRecentNamedAt: day(1),
      mostRecentAppearanceAt: day(1),
      ...overrides,
    };
  }

  function slot(
    matchNumber: number,
    playerId: string,
    positionId: number | null,
    formation: string | null = '4-2-3-1',
  ): StartingSlotRow {
    return {
      matchId: `m_${matchNumber}`,
      playerId,
      positionId,
      formation,
      kickoffAt: day(matchNumber),
    };
  }

  function appeared(playerId: string, appearances: number, starts: number) {
    const aggregate = emptyPlayerAggregate(playerId);

    aggregate.appearances = appearances;
    aggregate.starts = starts;
    aggregate.matchesWithLineupData = appearances;
    aggregate.minutesPlayed = {
      total: appearances * 90,
      matchesWithData: appearances,
    };

    return aggregate;
  }

  function evidence(overrides: Partial<SquadEvidence> = {}): SquadEvidence {
    return {
      club,
      matches: [],
      members: [],
      startingSlots: [],
      aggregates: [],
      ...overrides,
    };
  }

  describe('analyseSquad', () => {
    const loadEvidence = vi.fn();
    const repository = { loadEvidence } as unknown as SquadAnalysisRepository;
    let service: SquadAnalysisService;

    beforeEach(() => {
      vi.clearAllMocks();
      loadEvidence.mockResolvedValue(evidence());
      service = new SquadAnalysisService(repository);
    });

    it.each([
      [{ clubId: '', season: '2026/2027' }, 'clubId'],
      [{ clubId: 'c_1', season: ' ' }, 'season'],
      [{ clubId: 'c_1', season: '2026/2027', leagueId: '' }, 'leagueId'],
    ])('rejects %o before any database work', async (query, field) => {
      const error = await service
        .analyseSquad(query)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(InvalidSquadAnalysisQueryError);
      expect((error as Error).message).toContain(field);
      expect(loadEvidence).not.toHaveBeenCalled();
    });

    it('loads evidence for exactly the requested club and scope', async () => {
      await service.analyseSquad({
        clubId: 'c_1',
        season: '2026/2027',
        leagueId: 'l_1',
      });

      expect(loadEvidence).toHaveBeenCalledWith({
        clubId: 'c_1',
        season: '2026/2027',
        leagueId: 'l_1',
      });
    });

    it('returns null for an unknown club', async () => {
      loadEvidence.mockResolvedValue(null);

      await expect(
        service.analyseSquad({ clubId: 'missing', season: '2026/2027' }),
      ).resolves.toBeNull();
    });
  });

  describe('a club with no ingested matches', () => {
    const result = buildSquadAnalysis(scope, evidence());

    it('reports the club with empty evidence', () => {
      expect(result.club).toEqual(club);
      expect(result.matches).toEqual({
        total: 0,
        earliestKickoffAt: null,
        latestKickoffAt: null,
        leagueIds: [],
        formations: [],
      });
      expect(result.observedSquad).toEqual([]);
    });

    it('lists every mapped position with zero starts and no unknown section', () => {
      expect(result.positionalAnalysis.positions).toHaveLength(11);
      expect(
        result.positionalAnalysis.positions.every(
          (position) =>
            position.distinctPlayers === 0 && position.totalStarts === 0,
        ),
      ).toBe(true);
      expect(result.positionalAnalysis.unknown).toBeNull();
    });

    it('states that nothing was observed', () => {
      expect(result.limitations.map((l) => l.code)).toContain(
        'no_ingested_matches',
      );
    });
  });

  describe('positions', () => {
    // Three matches in two formations. `versatile` starts twice in central
    // midfield and once at right wing-back; `cb1`, `cb2` and `cb3` share
    // centre-back; `nopos` and `oddpos` have no usable position.
    const result = buildSquadAnalysis(
      scope,
      evidence({
        matches: [
          matchRow(1),
          matchRow(2, { formation: '3-4-2-1' }),
          matchRow(3),
          matchRow(4, { hasLineups: false, formation: null }),
        ],
        members: [
          member('versatile', { matchdaySquads: 3 }),
          member('cb1', { matchdaySquads: 3 }),
          member('cb2', { matchdaySquads: 2 }),
          member('cb3'),
          member('nopos'),
          member('oddpos'),
          member('unused', {
            matchdaySquads: 3,
            withoutAppearance: 3,
            withoutPlayerStatistics: 1,
            mostRecentAppearanceAt: null,
          }),
        ],
        startingSlots: [
          slot(1, 'versatile', 64),
          slot(1, 'cb1', 34),
          slot(1, 'cb2', 36),
          slot(2, 'versatile', 62, '3-4-2-1'),
          slot(2, 'cb1', 33, '3-4-2-1'),
          slot(2, 'cb3', 35, '3-4-2-1'),
          slot(2, 'nopos', null, '3-4-2-1'),
          slot(2, 'oddpos', 999, '3-4-2-1'),
          slot(3, 'versatile', 66),
          slot(3, 'cb1', 34),
          slot(3, 'cb2', 36),
        ],
        aggregates: [
          appeared('versatile', 3, 3),
          appeared('cb1', 3, 3),
          appeared('cb2', 2, 2),
          appeared('cb3', 1, 1),
          appeared('nopos', 1, 1),
          appeared('oddpos', 1, 1),
        ],
      }),
    );
    const player = (id: string) =>
      result.observedSquad.find((entry) => entry.playerId === id)!;
    const position = (name: string) =>
      result.positionalAnalysis.positions.find(
        (entry) => entry.position === name,
      )!;

    it('takes the most frequent starting position as primary', () => {
      const { positions } = player('versatile');

      expect(positions.lineupStarts).toBe(3);
      expect(positions.primary).toMatchObject({
        position: 'central_midfield',
        starts: 2,
        shareOfStarts: { count: 2, of: 3, percentage: 66.7 },
        positionIds: [
          { positionId: 64, starts: 1 },
          { positionId: 66, starts: 1 },
        ],
        formations: [{ formation: '4-2-3-1', matches: 2 }],
        mostRecentStartAt: day(3),
      });
      expect(positions.primaryTied).toBe(false);
      expect(positions.secondary).toEqual([
        {
          position: 'right_wing_back',
          starts: 1,
          shareOfStarts: { count: 1, of: 3, percentage: 33.3 },
          positionIds: [{ positionId: 62, starts: 1 }],
          formations: [{ formation: '3-4-2-1', matches: 1 }],
          mostRecentStartAt: day(2),
        },
      ]);
      expect(positions.unknown).toBeNull();
    });

    it('reports the share of club matches a player started', () => {
      expect(player('versatile').positions.shareOfClubMatchesStarted).toEqual({
        count: 3,
        of: 4,
        percentage: 75,
      });
      expect(player('cb3').positions.shareOfClubMatchesStarted).toEqual({
        count: 1,
        of: 4,
        percentage: 25,
      });
    });

    it('counts distinct players and start distribution per position', () => {
      expect(position('centre_back')).toEqual({
        position: 'centre_back',
        label: 'Centre-back',
        distinctPlayers: 3,
        totalStarts: 6,
        matchesWithStarter: 3,
        positionIds: [
          { positionId: 34, starts: 2 },
          { positionId: 36, starts: 2 },
          { positionId: 33, starts: 1 },
          { positionId: 35, starts: 1 },
        ],
        players: [
          {
            playerId: 'cb1',
            name: 'Player cb1',
            starts: 3,
            shareOfPositionStarts: { count: 3, of: 6, percentage: 50 },
            shareOfClubMatches: { count: 3, of: 4, percentage: 75 },
            mostRecentStartAt: day(3),
          },
          {
            playerId: 'cb2',
            name: 'Player cb2',
            starts: 2,
            shareOfPositionStarts: { count: 2, of: 6, percentage: 33.3 },
            shareOfClubMatches: { count: 2, of: 4, percentage: 50 },
            mostRecentStartAt: day(3),
          },
          {
            playerId: 'cb3',
            name: 'Player cb3',
            starts: 1,
            shareOfPositionStarts: { count: 1, of: 6, percentage: 16.7 },
            shareOfClubMatches: { count: 1, of: 4, percentage: 25 },
            mostRecentStartAt: day(2),
          },
        ],
      });
    });

    it('lists unobserved positions with zero starts in pitch order', () => {
      expect(
        result.positionalAnalysis.positions.map((entry) => entry.position),
      ).toEqual([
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
      ]);
      expect(position('striker')).toMatchObject({
        distinctPlayers: 0,
        totalStarts: 0,
        players: [],
      });
    });

    it('reports missing and unrecognised positions as unknown, never guessing', () => {
      expect(result.positionalAnalysis.unknown).toMatchObject({
        position: 'unknown',
        label: 'Unknown',
        distinctPlayers: 2,
        totalStarts: 2,
        positionIds: [
          { positionId: 999, starts: 1 },
          { positionId: null, starts: 1 },
        ],
      });
      expect(result.positionalAnalysis.unknownEvidence).toEqual({
        missingPositionId: 1,
        unrecognisedPositionIds: [{ positionId: 999, starts: 1 }],
      });
      expect(player('oddpos').positions).toMatchObject({
        primary: null,
        secondary: [],
        unknown: { position: 'unknown', starts: 1 },
      });
    });

    it('distinguishes unused squad members from players who appeared', () => {
      const unused = player('unused');

      expect(unused).toMatchObject({
        status: 'named_without_appearance',
        matchdaySquads: { matches: 3, withoutAppearance: 3 },
        mostRecentAppearanceAt: null,
        appearances: { matches: 0, starts: 0 },
        positions: { lineupStarts: 0, primary: null },
      });
      expect(unused.core.goals.total).toBeNull();
      expect(player('cb1').status).toBe('appeared');
      expect(result.observedSquad.at(-1)!.playerId).toBe('unused');
    });

    it('reports coverage, including starting slots by evidence', () => {
      expect(result.coverage).toEqual({
        clubMatches: 4,
        matchesWithTeamStatistics: 4,
        matchesWithFormation: 3,
        matchesWithLineups: 3,
        matchesWithPlayerStatistics: 4,
        startingSlots: {
          total: 11,
          mappedPosition: 9,
          missingPositionId: 1,
          unrecognisedPositionId: 1,
        },
        matchdaySquadEntries: {
          total: 14,
          withoutLineupEntry: 0,
          withoutPlayerStatistics: 1,
        },
      });
    });

    it('summarises matches and formations', () => {
      expect(result.matches).toEqual({
        total: 4,
        earliestKickoffAt: day(1),
        latestKickoffAt: day(4),
        leagueIds: ['l_1'],
        formations: [
          { formation: '4-2-3-1', matches: 2 },
          { formation: '3-4-2-1', matches: 1 },
          { formation: null, matches: 1 },
        ],
      });
    });

    it('states standing and data-driven limitations without judging depth', () => {
      const codes = result.limitations.map((limitation) => limitation.code);

      expect(codes).toEqual([
        'observed_not_authoritative_squad',
        'historical_membership_not_current',
        'absence_not_interpreted',
        'formation_slot_not_natural_position',
        'minutes_not_attributed_to_positions',
        'provisional_position_mapping',
        'no_depth_judgement',
        'matches_without_lineups',
        'unknown_starting_positions',
        'lineup_entries_without_statistics',
      ]);
      expect(result.positionMapping.status).toBe('provisional');
      expect(JSON.stringify(result)).not.toMatch(
        /inadequate|insufficient|shortage|recommend|need/i,
      );
    });
  });

  it('flags a tie for primary position and breaks it by most recent start', () => {
    const result = buildSquadAnalysis(
      scope,
      evidence({
        matches: [matchRow(1), matchRow(2)],
        members: [member('p_1', { matchdaySquads: 2 })],
        startingSlots: [slot(1, 'p_1', 115), slot(2, 'p_1', 85)],
        aggregates: [appeared('p_1', 2, 2)],
      }),
    );
    const { positions } = result.observedSquad[0];

    expect(positions.primary!.position).toBe('attacking_midfield');
    expect(positions.primaryTied).toBe(true);
    expect(positions.secondary.map((entry) => entry.position)).toEqual([
      'striker',
    ]);
  });

  it('computes shares to one decimal place and null for an empty base', () => {
    expect(share(1, 3)).toEqual({ count: 1, of: 3, percentage: 33.3 });
    expect(share(2, 3)).toEqual({ count: 2, of: 3, percentage: 66.7 });
    expect(share(0, 0)).toEqual({ count: 0, of: 0, percentage: null });
  });
});
