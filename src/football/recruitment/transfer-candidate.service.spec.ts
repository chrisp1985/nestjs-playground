import { describe, expect, it, vi } from 'vitest';
import { emptyPlayerAggregate } from '../statistics/player-aggregation.query.js';
import type {
  CandidateRow,
  RecentAppearanceRow,
} from './transfer-candidate.query.js';
import type {
  CandidateSearchEvidence,
  TransferCandidateRepository,
} from './transfer-candidate.repository.js';
import {
  buildSearchResult,
  InvalidTransferCandidateSearchError,
  TransferCandidateService,
} from './transfer-candidate.service.js';
import { validateTransferCandidateSearch } from './transfer-candidate.validation.js';

const at = (iso: string) => new Date(iso);

function candidateRow(playerId: string, rank: number): CandidateRow {
  return {
    rank,
    playerId,
    name: `Player ${playerId}`,
    imageUrl: null,
    sortValue: 90,
    aggregate: { ...emptyPlayerAggregate(playerId), appearances: 1 },
  };
}

function recent(
  playerId: string,
  overrides: Partial<RecentAppearanceRow>,
): RecentAppearanceRow {
  return {
    playerId,
    matchId: 'm_1',
    kickoffAt: at('2026-10-01T15:00:00Z'),
    clubId: 'c_a',
    clubName: 'Club A',
    clubImageUrl: null,
    leagueId: 'l_1',
    leagueName: 'League One',
    withinRecruitmentLeagues: true,
    isLatestInSeason: true,
    isLatestInScope: true,
    ...overrides,
  };
}

function evidence(
  overrides: Partial<CandidateSearchEvidence> = {},
): CandidateSearchEvidence {
  return {
    search: {
      totalEligible: 1,
      excludedByClub: 0,
      excludedWithAmbiguousClubEvidence: 0,
      playersInScope: 30,
      candidates: [candidateRow('p_1', 1)],
    },
    leagueCoverage: [
      {
        leagueId: 'l_1',
        name: 'League One',
        matches: 4,
        earliestKickoffAt: at('2026-08-01T15:00:00Z'),
        latestKickoffAt: at('2026-10-01T15:00:00Z'),
        matchesWithPlayerStatistics: 4,
        matchesWithAdvancedStatistics: 3,
        matchesWithLineups: 4,
      },
    ],
    excludedClub: null,
    clubs: [
      {
        playerId: 'p_1',
        clubId: 'c_a',
        name: 'Club A',
        imageUrl: null,
        appearances: 1,
        starts: 1,
        minutesPlayed: { total: 90, matchesWithData: 1 },
      },
    ],
    leagues: [
      {
        playerId: 'p_1',
        leagueId: 'l_1',
        name: 'League One',
        appearances: 1,
        starts: 1,
        minutesPlayed: { total: 90, matchesWithData: 1 },
      },
    ],
    startingSlots: [
      {
        matchId: 'm_1',
        playerId: 'p_1',
        positionId: 64,
        formation: '4-3-3',
        kickoffAt: at('2026-09-01T15:00:00Z'),
      },
      {
        matchId: 'm_2',
        playerId: 'p_1',
        positionId: 104,
        formation: '4-3-3',
        kickoffAt: at('2026-10-01T15:00:00Z'),
      },
      {
        matchId: 'm_3',
        playerId: 'p_1',
        positionId: 64,
        formation: '4-3-3',
        kickoffAt: at('2026-08-01T15:00:00Z'),
      },
      {
        matchId: 'm_4',
        playerId: 'p_1',
        positionId: 999,
        formation: null,
        kickoffAt: at('2026-07-01T15:00:00Z'),
      },
    ],
    recentAppearances: [recent('p_1', {})],
    ...overrides,
  };
}

const search = validateTransferCandidateSearch({
  season: '2026/2027',
  leagueIds: ['l_1', 'l_9'],
  positions: ['striker'],
  minMinutes: 0,
});

describe('buildSearchResult', () => {
  it('assembles a candidate from its evidence', () => {
    const result = buildSearchResult(search, evidence());
    const [candidate] = result.candidates;

    expect(result).toMatchObject({
      totalEligibleCandidates: 1,
      returnedCandidates: 1,
      exclusion: null,
      dataNature: { observedPerformanceOnly: true },
    });
    expect(candidate).toMatchObject({
      rank: 1,
      playerId: 'p_1',
      sortValue: { metric: 'minutesPlayed', value: 90 },
      mostRecentObservedClub: {
        status: 'observed',
        club: { clubId: 'c_a', name: 'Club A' },
        clubs: [{ clubId: 'c_a' }],
      },
      mostRecentAppearanceInScope: { matchId: 'm_1', clubId: 'c_a' },
      clubsInScope: [{ clubId: 'c_a', appearances: 1 }],
      leaguesInScope: [{ leagueId: 'l_1' }],
    });
    expect(candidate.clubsInScope[0]).not.toHaveProperty('playerId');
    expect(candidate.appearances.matches).toBe(1);
  });

  it('reports positional evidence and the requested positions it matched', () => {
    const { positions } = buildSearchResult(search, evidence()).candidates[0];

    expect(positions.lineupStarts).toBe(4);
    expect(positions.primary).toMatchObject({
      position: 'central_midfield',
      starts: 2,
      shareOfStarts: { count: 2, of: 4, percentage: 50 },
    });
    expect(positions.secondary.map((p) => p.position)).toEqual(['striker']);
    expect(positions.unknown).toMatchObject({
      starts: 1,
      positionIds: [{ positionId: 999, starts: 1 }],
    });
    expect(positions.matchedRequestedPositions).toEqual([
      {
        position: 'striker',
        starts: 1,
        shareOfStarts: { count: 1, of: 4, percentage: 25 },
        isPrimary: false,
      },
    ]);
  });

  it('does not choose between clubs at the same latest kick-off', () => {
    const result = buildSearchResult(
      search,
      evidence({
        recentAppearances: [
          recent('p_1', { clubId: 'c_a', matchId: 'm_1' }),
          recent('p_1', {
            clubId: 'c_b',
            clubName: 'Club B',
            matchId: 'm_2',
            leagueId: 'l_3',
            withinRecruitmentLeagues: false,
            isLatestInScope: false,
          }),
        ],
      }),
    );
    const club = result.candidates[0].mostRecentObservedClub;

    expect(club.status).toBe('ambiguous');
    expect(club.club).toBeNull();
    expect(club.clubs.map((c) => c.clubId)).toEqual(['c_a', 'c_b']);
    expect(club.evidence).toHaveLength(2);
    expect(result.limitations.map((l) => l.code)).toContain(
      'ambiguous_most_recent_club',
    );
  });

  it('separates the latest in-scope appearance from the most recent club', () => {
    const result = buildSearchResult(
      search,
      evidence({
        recentAppearances: [
          recent('p_1', {
            clubId: 'c_t',
            clubName: 'Target',
            matchId: 'm_9',
            leagueId: 'l_3',
            withinRecruitmentLeagues: false,
            isLatestInScope: false,
          }),
          recent('p_1', {
            kickoffAt: at('2026-09-01T15:00:00Z'),
            isLatestInSeason: false,
          }),
        ],
      }),
    );
    const [candidate] = result.candidates;

    expect(candidate.mostRecentObservedClub.club?.clubId).toBe('c_t');
    expect(candidate.mostRecentObservedClub.evidence[0]).toMatchObject({
      withinRecruitmentLeagues: false,
    });
    expect(candidate.mostRecentAppearanceInScope).toMatchObject({
      clubId: 'c_a',
      kickoffAt: at('2026-09-01T15:00:00Z'),
    });
  });

  it('describes data coverage and its limitations', () => {
    const result = buildSearchResult(search, evidence());

    expect(result.dataCoverage).toEqual({
      matchesInScope: 4,
      earliestKickoffAt: at('2026-08-01T15:00:00Z'),
      latestKickoffAt: at('2026-10-01T15:00:00Z'),
      leagues: [
        {
          leagueId: 'l_1',
          name: 'League One',
          matches: 4,
          matchesWithPlayerStatistics: 4,
          matchesWithAdvancedStatistics: 3,
          matchesWithLineups: 4,
        },
      ],
      requestedLeaguesWithoutMatches: ['l_9'],
      playersWithAppearancesInScope: 30,
    });
    expect(result.limitations.map((l) => l.code)).toEqual(
      expect.arrayContaining([
        'observed_performance_only',
        'most_recent_club_not_registration',
        'no_unheld_attributes',
        'no_suitability_judgement',
        'small_sample',
        'requested_leagues_without_matches',
        'matches_without_advanced_statistics',
        'unknown_starting_positions',
      ]),
    );
  });

  it('explains an empty result', () => {
    const result = buildSearchResult(
      search,
      evidence({
        search: {
          totalEligible: 0,
          excludedByClub: 0,
          excludedWithAmbiguousClubEvidence: 0,
          playersInScope: 30,
          candidates: [],
        },
        clubs: [],
        leagues: [],
        startingSlots: [],
        recentAppearances: [],
      }),
    );

    expect(result.candidates).toEqual([]);
    expect(result.returnedCandidates).toBe(0);
    expect(
      result.limitations.find((l) => l.code === 'no_matching_candidates'),
    ).toMatchObject({ message: expect.stringContaining('30 players') });
  });

  it('summarises the exclusion', () => {
    const excluding = validateTransferCandidateSearch({
      season: '2026/2027',
      excludeClubId: 'c_t',
      minMinutes: 0,
    });
    const result = buildSearchResult(
      excluding,
      evidence({
        excludedClub: { clubId: 'c_t', name: 'Target', imageUrl: null },
        search: {
          ...evidence().search,
          excludedByClub: 3,
          excludedWithAmbiguousClubEvidence: 1,
        },
      }),
    );

    expect(result.exclusion).toEqual({
      clubId: 'c_t',
      clubName: 'Target',
      excludedCandidates: 3,
      excludedWithAmbiguousClubEvidence: 1,
    });
    expect(result.limitations.map((l) => l.code)).toContain(
      'ambiguous_club_evidence_excluded',
    );
  });

  it('never invents attributes the database does not hold', () => {
    const [candidate] = buildSearchResult(search, evidence()).candidates;

    for (const field of [
      'age',
      'dateOfBirth',
      'contract',
      'contractExpiry',
      'marketValue',
      'transferValue',
      'availability',
      'suitability',
      'score',
      'recommendation',
    ]) {
      expect(candidate).not.toHaveProperty(field);
    }
  });
});

describe('TransferCandidateService', () => {
  it('validates before any database work', async () => {
    const repository = { search: vi.fn() };
    const service = new TransferCandidateService(
      repository as unknown as TransferCandidateRepository,
    );

    await expect(
      service.searchCandidates({
        season: '2026/2027',
        minMinutes: 0,
        sort: { metric: 'player_id; DROP TABLE football_players' },
      }),
    ).rejects.toBeInstanceOf(InvalidTransferCandidateSearchError);
    expect(repository.search).not.toHaveBeenCalled();
  });

  it('passes the validated search to the repository', async () => {
    const repository = { search: vi.fn().mockResolvedValue(evidence()) };
    const service = new TransferCandidateService(
      repository as unknown as TransferCandidateRepository,
    );

    const result = await service.searchCandidates({
      season: '2026/2027',
      minMinutes: 0,
      limit: 5,
    });

    expect(repository.search).toHaveBeenCalledWith(
      expect.objectContaining({
        criteria: expect.objectContaining({ limit: 5 }),
      }),
    );
    expect(result.criteria.limit).toBe(5);
  });
});
