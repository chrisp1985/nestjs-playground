import { describe, expect, it } from 'vitest';
import type { MostRecentObservedClub } from '../../recruitment/transfer-candidate.dto.js';
import type { TransferAnalysisCriteria } from '../transfer-analysis.dto.js';
import type { AvailableClubEvidence } from '../transfer-analysis.evidence.js';
import {
  candidateClubScope,
  targetClubScope,
} from './competitive-context.scope.js';

const observed = (
  leagueIds: string[],
  overrides: Partial<MostRecentObservedClub> = {},
) => ({
  mostRecentObservedClub: {
    status: 'observed',
    club: { clubId: 'c_1', name: 'Club 1', imageUrl: 'private' },
    clubs: [{ clubId: 'c_1', name: 'Club 1', imageUrl: 'private' }],
    lastAppearanceAt: new Date(0),
    evidence: leagueIds.map((leagueId, index) => ({
      matchId: `m_${index}`,
      kickoffAt: new Date(0),
      clubId: 'c_1',
      clubName: 'Club 1',
      leagueId,
      leagueName: `League ${leagueId}`,
      withinRecruitmentLeagues: false,
    })),
    basis: '',
    ...overrides,
  } satisfies MostRecentObservedClub as MostRecentObservedClub,
});

describe('candidateClubScope', () => {
  it('uses the league of the latest appearance, inside the search or not', () => {
    expect(candidateClubScope(observed(['l_1', 'l_1']))).toEqual({
      status: 'resolved',
      club: { clubId: 'c_1', name: 'Club 1' },
      league: { leagueId: 'l_1', name: 'League l_1' },
    });
  });

  it('chooses neither an ambiguous club nor an ambiguous league', () => {
    expect(
      candidateClubScope(
        observed(['l_1'], { status: 'ambiguous', club: null }),
      ),
    ).toEqual({ status: 'ambiguous_club' });
    expect(candidateClubScope(observed(['l_1', 'l_2'])).status).toBe(
      'ambiguous_league',
    );
    expect(candidateClubScope(observed([])).status).toBe('ambiguous_league');
  });
});

describe('targetClubScope', () => {
  const scope = (leagueId: string | null, leagueIds: string[]) =>
    targetClubScope(
      { leagueId } as TransferAnalysisCriteria,
      {
        tactical: {
          club: { clubId: 'c_t', name: 'Target', imageUrl: null },
          matches: { leagueIds },
        },
      } as unknown as AvailableClubEvidence,
    );

  it('uses the requested league, or the only one observed', () => {
    expect(scope('l_9', ['l_1', 'l_9'])).toMatchObject({
      status: 'resolved',
      league: { leagueId: 'l_9' },
    });
    expect(scope(null, ['l_1'])).toMatchObject({
      status: 'resolved',
      league: { leagueId: 'l_1' },
    });
  });

  it('chooses no league among several', () => {
    expect(scope(null, ['l_1', 'l_2'])).toEqual({
      status: 'ambiguous_league',
      club: { clubId: 'c_t', name: 'Target' },
    });
  });
});
